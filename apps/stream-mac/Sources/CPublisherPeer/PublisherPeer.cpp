#include "PublisherPeer.h"
#include "RdpUdpRtp.h"

#include <rtc/rtc.hpp>

#include <atomic>
#include <cmath>
#include <cstdio>
#include <iterator>
#include <map>
#include <memory>
#include <mutex>
#include <set>
#include <string>
#include <vector>

namespace {

constexpr const char *kCname = "lobe-stream";
constexpr const char *kVideoMid = "video";
constexpr const char *kAudioMid = "audio";
constexpr int kPayloadH264 = 96;
constexpr int kPayloadH265 = 98;
constexpr int kPayloadOpus = 111;
constexpr uint32_t kSsrcs[2] = {0x4c4f4201, 0x4c4f4202};
// Window streams (lsp_add_stream) use SSRCs from a pool declared in the offer: a receiver with an
// audio and a video track drops RTP of an SSRC it was never told about.
constexpr uint32_t kWindowSsrcBase = LSP_WINDOW_SSRC_BASE;
constexpr uint32_t kWindowSlots = LSP_WINDOW_SLOTS;
// One app's sound each (lsp_add_audio_stream), from a pool declared in the offer like the windows'.
constexpr uint32_t kAppAudioSsrcBase = LSP_APP_AUDIO_SSRC_BASE;
constexpr uint32_t kAppAudioSlots = LSP_APP_AUDIO_SLOTS;
constexpr uint32_t kAudioSsrc = 0x4c4f4203;
constexpr size_t kMaxFragment = 1200;
constexpr unsigned kNackHistoryPackets = 4096;
constexpr auto kPacingInterval = std::chrono::milliseconds(2);

struct ChannelSpec {
  const char *label;
  bool lossy;
};
// A late pointer move is worthless; an "up" that never arrives strands a finger, so only moves
// ride the lossy pointer channel. Stats are fire-and-forget too.
constexpr ChannelSpec kChannels[] = {
    {"clipboard", false}, {"control", false}, {"files", false},
    {"input", false},     {"pointer", true},  {"stats", true},
};
// Opened later with lsp_open_channel, by index from std::size(kChannels): an older viewer that never
// asked for them sees an offer it knows.
constexpr ChannelSpec kOptionalChannels[] = {{"rdp-v1", false}};
static_assert(std::size(kChannels) + std::size(kOptionalChannels) == LSP_CHANNEL_COUNT);

thread_local std::string lastError;

const char *stateName(rtc::PeerConnection::State state) {
  switch (state) {
  case rtc::PeerConnection::State::New: return "new";
  case rtc::PeerConnection::State::Connecting: return "connecting";
  case rtc::PeerConnection::State::Connected: return "connected";
  case rtc::PeerConnection::State::Disconnected: return "disconnected";
  case rtc::PeerConnection::State::Failed: return "failed";
  case rtc::PeerConnection::State::Closed: return "closed";
  }
  return "new";
}

uint32_t readU32(const uint8_t *bytes) {
  return uint32_t(bytes[0]) << 24 | uint32_t(bytes[1]) << 16 | uint32_t(bytes[2]) << 8 | bytes[3];
}

/** Calls `each` with every packet of a compound RTCP message: its bytes and length. */
template <typename F> void forEachRtcp(const uint8_t *bytes, size_t size, F &&each) {
  for (size_t offset = 0; offset + 4 <= size;) {
    size_t length = ((size_t(bytes[offset + 2]) << 8 | bytes[offset + 3]) + 1) * 4;
    if (bytes[offset] >> 6 != 2 || offset + length > size) break;
    each(bytes + offset, length);
    offset += length;
  }
}

/**
 * The SSRCs a (compound) RTCP packet asks a keyframe of: PLI names it as the media source, FIR in its
 * FCI (rtp/rtcp.ts parseFeedback). 0 for a request that names none.
 */
std::vector<uint32_t> keyframeRequests(const rtc::binary &message) {
  std::vector<uint32_t> ssrcs;
  forEachRtcp(reinterpret_cast<const uint8_t *>(message.data()), message.size(), [&](const uint8_t *packet, size_t length) {
    uint8_t fmt = packet[0] & 0x1f;
    if (packet[1] != 206 || length < 12) return;
    if (fmt == 1) ssrcs.push_back(readU32(packet + 8));
    else if (fmt == 4) ssrcs.push_back(length >= 16 ? readU32(packet + 12) : 0);
  });
  return ssrcs;
}

/** The feedback packets (NACK, PLI, FIR) of a compound RTCP message that are about `ssrc`. */
std::vector<std::byte> feedbackFor(const rtc::Message &message, uint32_t ssrc) {
  std::vector<std::byte> out;
  forEachRtcp(reinterpret_cast<const uint8_t *>(message.data()), message.size(), [&](const uint8_t *packet, size_t length) {
    if ((packet[1] != 205 && packet[1] != 206) || length < 12 || readU32(packet + 8) != ssrc) return;
    auto *begin = reinterpret_cast<const std::byte *>(packet);
    out.insert(out.end(), begin, begin + length);
  });
  return out;
}

/** A NACK responder that counts the packets it sent again. */
class CountingNackResponder final : public rtc::MediaHandler {
public:
  std::atomic<uint64_t> resent{0};
  void outgoing(rtc::message_vector &messages, const rtc::message_callback &send) override { inner->outgoing(messages, send); }
  void incoming(rtc::message_vector &messages, const rtc::message_callback &send) override {
    inner->incoming(messages, [this, &send](rtc::message_ptr packet) {
      resent++;
      send(std::move(packet));
    });
  }

private:
  std::shared_ptr<rtc::RtcpNackResponder> inner = std::make_shared<rtc::RtcpNackResponder>(kNackHistoryPackets);
};

/**
 * The video track's media handler: what the publisher sends goes through the chain of the stream it
 * is sent on (packetizer, sender reports, NACK storage), the viewer's feedback to the chain of the
 * SSRC it names, so a NACK for one window is never answered with another window's packet. Pacing
 * follows, shared by every stream.
 */
class StreamRouter final : public rtc::MediaHandler {
public:
  struct Chain {
    std::shared_ptr<rtc::MediaHandler> head;
    std::shared_ptr<rtc::RtpPacketizationConfig> config;
    std::shared_ptr<CountingNackResponder> nack;
  };

  /** The SSRC the next Track::send belongs to; set under the publisher's lock right before it. */
  uint32_t target = 0;

  void set(uint32_t ssrc, Chain chain) {
    std::lock_guard lock(mutex);
    chains[ssrc] = std::move(chain);
  }
  void remove(uint32_t ssrc) {
    std::lock_guard lock(mutex);
    chains.erase(ssrc);
  }
  uint64_t resent(uint32_t ssrc) {
    std::lock_guard lock(mutex);
    auto found = chains.find(ssrc);
    return found == chains.end() ? 0 : found->second.nack->resent.load();
  }
  std::shared_ptr<rtc::RtpPacketizationConfig> config(uint32_t ssrc) {
    std::lock_guard lock(mutex);
    auto found = chains.find(ssrc);
    return found == chains.end() ? nullptr : found->second.config;
  }

  void outgoing(rtc::message_vector &messages, const rtc::message_callback &send) override {
    std::shared_ptr<rtc::MediaHandler> head;
    {
      std::lock_guard lock(mutex);
      auto found = chains.find(target);
      if (found != chains.end()) head = found->second.head;
    }
    if (!head) {
      messages.clear();
      return;
    }
    head->outgoingChain(messages, send);
  }

  void incoming(rtc::message_vector &messages, const rtc::message_callback &send) override {
    std::map<uint32_t, Chain> current;
    {
      std::lock_guard lock(mutex);
      current = chains;
    }
    for (const auto &message : messages) {
      if (message->type != rtc::Message::Control) continue;
      for (auto &[ssrc, chain] : current) {
        auto feedback = feedbackFor(*message, ssrc);
        if (feedback.empty()) continue;
        rtc::message_vector one{rtc::make_message(feedback.begin(), feedback.end(), rtc::Message::Control)};
        chain.head->incomingChain(one, send);
      }
    }
  }

private:
  std::mutex mutex;
  std::map<uint32_t, Chain> chains;
};

StreamRouter::Chain makeAudioChain(std::shared_ptr<rtc::RtpPacketizationConfig> config) {
  auto packetizer = std::make_shared<rtc::RtpPacketizer>(config);
  packetizer->addToChain(std::make_shared<rtc::RtcpSrReporter>(config));
  // Audio needs no NACK history: a lost 20 ms packet is concealed, never retransmitted.
  auto nack = std::make_shared<CountingNackResponder>();
  return {packetizer, config, nack};
}

StreamRouter::Chain makeVideoChain(std::shared_ptr<rtc::RtpPacketizationConfig> config, int codec) {
  auto nack = std::make_shared<CountingNackResponder>();
  std::shared_ptr<rtc::MediaHandler> packetizer;
  if (codec == LSP_CODEC_H264) {
    packetizer = std::make_shared<rtc::H264RtpPacketizer>(rtc::NalUnit::Separator::Length, config, kMaxFragment);
  } else {
    packetizer = std::make_shared<rtc::H265RtpPacketizer>(rtc::NalUnit::Separator::Length, config, kMaxFragment);
  }
  packetizer->addToChain(std::make_shared<rtc::RtcpSrReporter>(config));
  packetizer->addToChain(nack);
  return {packetizer, config, nack};
}

uint32_t rtpClock(int64_t captureUs, double ratePerUs) {
  return uint32_t(uint64_t(std::floor(double(captureUs) * ratePerUs)) & 0xffffffffu);
}

template <typename F> int guarded(F &&body) {
  try {
    body();
    return 0;
  } catch (const std::exception &error) {
    lastError = error.what();
    return -1;
  }
}

} // namespace

struct lsp_publisher {
  lsp_callbacks callbacks;
  std::shared_ptr<rtc::PeerConnection> pc;
  std::shared_ptr<rtc::Track> video;
  std::shared_ptr<rtc::Track> audio;
  std::shared_ptr<rtc::RtpPacketizationConfig> audioConfig;
  /** The audio track's handler: the main sound's chain and one per app's sound, by SSRC. */
  std::shared_ptr<StreamRouter> audioRouter = std::make_shared<StreamRouter>();
  std::map<uint32_t, std::shared_ptr<rtc::RtpPacketizationConfig>> appAudioConfigs;
  std::set<uint32_t> appAudio;
  std::shared_ptr<rtc::DataChannel> channels[LSP_CHANNEL_COUNT];
  // Guards the slots of channels opened after lsp_create, which senders on other threads read. Never
  // held while libdatachannel waits for a callback: a callback may send.
  std::mutex channelMutex;
  // One lsp_open_channel at a time, so a channel is never created twice.
  std::mutex openMutex;
  // One chain per codec of the main stream, kept for the session: a fresh config would restart its
  // SSRC's sequence numbers, which the viewer's SRTP replay check takes for old packets and drops.
  std::shared_ptr<StreamRouter> router = std::make_shared<StreamRouter>();
  int codec = LSP_CODEC_H264;
  /** Window streams by SSRC, with the codec each was added in. */
  std::map<uint32_t, int> streams;
  /** Every window SSRC's config once used, kept so a reused SSRC goes on counting its sequence. */
  std::map<uint32_t, std::shared_ptr<rtc::RtpPacketizationConfig>> windowConfigs;
  // Spreads a large IDR over a few milliseconds instead of one burst a congested hop would drop.
  double pacingBitsPerSecond = 60'000'000;
  // The pacer last replaced, kept until the next change so the packets it still holds go out.
  std::shared_ptr<rtc::MediaHandler> retiredPacer;
  std::mutex mutex;
  /** The rdp-udp track once lsp_add_rdp_udp added it, and the next sequence number on it. */
  std::shared_ptr<rtc::Track> rdpUdp;
  uint16_t rdpUdpSequence = 0;
  std::mutex rdpUdpMutex;
  /** Cleared by lsp_close: callbacks check it, so none reaches a "user" being torn down. */
  std::atomic<bool> live{true};

  void attachRouter() {
    for (int index = 0; index < 2; index++) {
      auto config = std::make_shared<rtc::RtpPacketizationConfig>(
          kSsrcs[index], kCname, index == LSP_CODEC_H264 ? kPayloadH264 : kPayloadH265, 90'000);
      router->set(kSsrcs[index], makeVideoChain(config, index));
    }
    router->setNext(std::make_shared<rtc::PacingHandler>(pacingBitsPerSecond, kPacingInterval));
    video->setMediaHandler(router);
  }

  std::shared_ptr<rtc::DataChannel> channel(int index) {
    std::lock_guard lock(channelMutex);
    return channels[index];
  }

  /** Reports the channel's open, messages and close as `name`. */
  void watch(const std::shared_ptr<rtc::DataChannel> &channel, lsp_channel name) {
    channel->onOpen([this, name] {
      if (live && callbacks.on_channel_open) callbacks.on_channel_open(callbacks.user, name);
    });
    channel->onClosed([this, name] {
      if (live && callbacks.on_channel_close) callbacks.on_channel_close(callbacks.user, name);
    });
    channel->onMessage([this, name](rtc::message_variant message) {
      if (!live || !callbacks.on_channel_message) return;
      if (auto *text = std::get_if<std::string>(&message)) {
        callbacks.on_channel_message(callbacks.user, name, reinterpret_cast<const uint8_t *>(text->data()), text->size(), false);
      } else if (auto *bytes = std::get_if<rtc::binary>(&message)) {
        callbacks.on_channel_message(callbacks.user, name, reinterpret_cast<const uint8_t *>(bytes->data()), bytes->size(), true);
      }
    });
  }

  /** Hands one access unit to the chain of `ssrc`; the caller holds `mutex`. */
  bool sendOn(uint32_t ssrc, const uint8_t *data, size_t size, int64_t captureUs) {
    auto config = router->config(ssrc);
    if (!config) return false;
    // The track's own result is not used: with pacing it reports false for every frame it queues.
    return guarded([&] {
             config->timestamp = rtpClock(captureUs, 0.09);
             router->target = ssrc;
             video->send(reinterpret_cast<const std::byte *>(data), size);
           }) == 0;
  }
};

extern "C" {

lsp_publisher *lsp_create(const lsp_ice_server *servers, int count, const char *bindAddress, lsp_callbacks callbacks) {
  auto *publisher = new lsp_publisher();
  publisher->callbacks = callbacks;
  int rc = guarded([&] {
    rtc::Configuration config;
    // The offer is made in lsp_start, once Swift can take the callbacks; left on, the first
    // createDataChannel below would make it while nobody listens.
    config.disableAutoNegotiation = true;
    if (bindAddress && *bindAddress) config.bindAddress = std::string(bindAddress);
    for (int i = 0; i < count; i++) {
      const auto &server = servers[i];
      if (server.kind == LSP_ICE_STUN) {
        config.iceServers.emplace_back(std::string(server.hostname), server.port);
        continue;
      }
      auto relay = server.kind == LSP_ICE_TURN_TLS   ? rtc::IceServer::RelayType::TurnTls
                   : server.kind == LSP_ICE_TURN_TCP ? rtc::IceServer::RelayType::TurnTcp
                                                     : rtc::IceServer::RelayType::TurnUdp;
      config.iceServers.emplace_back(std::string(server.hostname), server.port,
                                     std::string(server.username ? server.username : ""),
                                     std::string(server.password ? server.password : ""), relay);
    }
    auto pc = std::make_shared<rtc::PeerConnection>(config);
    publisher->pc = pc;

    pc->onLocalDescription([publisher](rtc::Description description) {
      if (!publisher->live || !publisher->callbacks.on_local_description) return;
      std::string sdp = std::string(description);
      std::string type = description.typeString();
      publisher->callbacks.on_local_description(publisher->callbacks.user, sdp.c_str(), type.c_str());
    });
    pc->onLocalCandidate([publisher](rtc::Candidate candidate) {
      if (!publisher->live || !publisher->callbacks.on_local_candidate) return;
      std::string line = std::string(candidate);
      std::string mid = candidate.mid();
      publisher->callbacks.on_local_candidate(publisher->callbacks.user, line.c_str(), mid.c_str());
    });
    pc->onStateChange([publisher](rtc::PeerConnection::State state) {
      if (publisher->live && publisher->callbacks.on_state)
        publisher->callbacks.on_state(publisher->callbacks.user, stateName(state));
    });

    // SendRecv so the viewer's track may send RTCP NACKs (a recvonly track refuses to send).
    rtc::Description::Video video(kVideoMid, rtc::Description::Direction::SendRecv);
    video.addH264Codec(kPayloadH264);
    video.addH265Codec(kPayloadH265);
    video.addSSRC(kSsrcs[LSP_CODEC_H264], kCname);
    video.addSSRC(kSsrcs[LSP_CODEC_H265], kCname);
    for (uint32_t slot = 0; slot < kWindowSlots; slot++) video.addSSRC(kWindowSsrcBase + slot, kCname);
    publisher->video = pc->addTrack(video);
    publisher->video->onMessage(
        [publisher](rtc::binary message) {
          if (!publisher->live) return;
          for (uint32_t ssrc : keyframeRequests(message)) {
            bool window = ssrc != kSsrcs[0] && ssrc != kSsrcs[1] && ssrc != 0;
            if (window && publisher->callbacks.on_stream_keyframe_request)
              publisher->callbacks.on_stream_keyframe_request(publisher->callbacks.user, ssrc);
            else if (!window && publisher->callbacks.on_keyframe_request)
              publisher->callbacks.on_keyframe_request(publisher->callbacks.user);
          }
        },
        nullptr);
    publisher->attachRouter();

    // Audio needs no feedback: a lost 20 ms packet is concealed, never retransmitted.
    rtc::Description::Audio audio(kAudioMid, rtc::Description::Direction::SendOnly);
    audio.addOpusCodec(kPayloadOpus);
    audio.addSSRC(kAudioSsrc, kCname);
    for (uint32_t slot = 0; slot < kAppAudioSlots; slot++) audio.addSSRC(kAppAudioSsrcBase + slot, kCname);
    publisher->audio = pc->addTrack(audio);
    publisher->audioConfig =
        std::make_shared<rtc::RtpPacketizationConfig>(kAudioSsrc, kCname, kPayloadOpus, 48'000);
    publisher->audioRouter->set(kAudioSsrc, makeAudioChain(publisher->audioConfig));
    publisher->audio->setMediaHandler(publisher->audioRouter);

    for (int index = 0; index < int(std::size(kChannels)); index++) {
      rtc::DataChannelInit init;
      if (kChannels[index].lossy) {
        init.reliability.unordered = true;
        init.reliability.maxRetransmits = 0u;
      }
      auto channel = pc->createDataChannel(kChannels[index].label, init);
      publisher->watch(channel, lsp_channel(index));
      publisher->channels[index] = channel;
    }
  });
  if (rc != 0) {
    delete publisher;
    return nullptr;
  }
  return publisher;
}

int lsp_start(lsp_publisher *publisher) {
  return guarded([&] { publisher->pc->setLocalDescription(); });
}

int lsp_set_remote_description(lsp_publisher *publisher, const char *sdp, const char *type) {
  return guarded([&] { publisher->pc->setRemoteDescription(rtc::Description(sdp, type)); });
}

int lsp_add_remote_candidate(lsp_publisher *publisher, const char *candidate, const char *mid) {
  return guarded([&] { publisher->pc->addRemoteCandidate(rtc::Candidate(candidate, mid)); });
}

void lsp_use_codec(lsp_publisher *publisher, lsp_codec codec) {
  std::lock_guard lock(publisher->mutex);
  publisher->codec = codec;
}

void lsp_set_pacing(lsp_publisher *publisher, double bitsPerSecond) {
  std::lock_guard lock(publisher->mutex);
  if (bitsPerSecond == publisher->pacingBitsPerSecond) return;
  publisher->pacingBitsPerSecond = bitsPerSecond;
  guarded([&] {
    publisher->retiredPacer = publisher->router->next();
    publisher->router->setNext(std::make_shared<rtc::PacingHandler>(bitsPerSecond, kPacingInterval));
  });
}

bool lsp_send_video(lsp_publisher *publisher, lsp_codec codec, const uint8_t *data, size_t size, int64_t captureUs) {
  std::lock_guard lock(publisher->mutex);
  if (!publisher->live || publisher->codec != codec || !publisher->video->isOpen()) return false;
  return publisher->sendOn(kSsrcs[codec], data, size, captureUs);
}

bool lsp_add_stream(lsp_publisher *publisher, uint32_t ssrc, lsp_codec codec) {
  std::lock_guard lock(publisher->mutex);
  if (ssrc < kWindowSsrcBase || ssrc >= kWindowSsrcBase + kWindowSlots || publisher->streams.count(ssrc)) return false;
  return guarded([&] {
           uint8_t payloadType = codec == LSP_CODEC_H264 ? kPayloadH264 : kPayloadH265;
           auto &config = publisher->windowConfigs[ssrc];
           if (!config) config = std::make_shared<rtc::RtpPacketizationConfig>(ssrc, kCname, payloadType, 90'000);
           config->payloadType = payloadType;
           publisher->router->set(ssrc, makeVideoChain(config, codec));
           publisher->streams[ssrc] = codec;
         }) == 0;
}

bool lsp_add_audio_stream(lsp_publisher *publisher, uint32_t ssrc) {
  std::lock_guard lock(publisher->mutex);
  if (ssrc < kAppAudioSsrcBase || ssrc >= kAppAudioSsrcBase + kAppAudioSlots || publisher->appAudio.count(ssrc)) return false;
  return guarded([&] {
           auto &config = publisher->appAudioConfigs[ssrc];
           if (!config) config = std::make_shared<rtc::RtpPacketizationConfig>(ssrc, kCname, kPayloadOpus, 48'000);
           publisher->audioRouter->set(ssrc, makeAudioChain(config));
           publisher->appAudio.insert(ssrc);
         }) == 0;
}

void lsp_remove_audio_stream(lsp_publisher *publisher, uint32_t ssrc) {
  std::lock_guard lock(publisher->mutex);
  if (!publisher->appAudio.erase(ssrc)) return;
  publisher->audioRouter->remove(ssrc);
}

bool lsp_send_audio_stream(lsp_publisher *publisher, uint32_t ssrc, const uint8_t *data, size_t size, int64_t captureUs) {
  std::lock_guard lock(publisher->mutex);
  if (!publisher->live || !publisher->appAudio.count(ssrc) || !publisher->audio->isOpen()) return false;
  auto config = publisher->audioRouter->config(ssrc);
  if (!config) return false;
  return guarded([&] {
           config->timestamp = rtpClock(captureUs, 0.048);
           publisher->audioRouter->target = ssrc;
           publisher->audio->send(reinterpret_cast<const std::byte *>(data), size);
         }) == 0;
}

uint64_t lsp_resent_packets(lsp_publisher *publisher, uint32_t ssrc) { return publisher->router->resent(ssrc); }

void lsp_remove_stream(lsp_publisher *publisher, uint32_t ssrc) {
  std::lock_guard lock(publisher->mutex);
  if (!publisher->streams.erase(ssrc)) return;
  publisher->router->remove(ssrc);
}

bool lsp_send_stream(lsp_publisher *publisher, uint32_t ssrc, const uint8_t *data, size_t size, int64_t captureUs) {
  std::lock_guard lock(publisher->mutex);
  if (!publisher->live || !publisher->streams.count(ssrc) || !publisher->video->isOpen()) return false;
  return publisher->sendOn(ssrc, data, size, captureUs);
}

bool lsp_send_audio(lsp_publisher *publisher, const uint8_t *data, size_t size, int64_t captureUs) {
  std::lock_guard lock(publisher->mutex);
  if (!publisher->live || !publisher->audio->isOpen()) return false;
  return guarded([&] {
           publisher->audioConfig->timestamp = rtpClock(captureUs, 0.048);
           publisher->audioRouter->target = kAudioSsrc;
           publisher->audio->send(reinterpret_cast<const std::byte *>(data), size);
         }) == 0;
}

bool lsp_send(lsp_publisher *publisher, lsp_channel channel, const uint8_t *data, size_t size, bool binary) {
  if (channel < 0 || channel >= LSP_CHANNEL_COUNT) return false;
  auto dc = publisher->channel(channel);
  if (!publisher->live || !dc || !dc->isOpen()) return false;
  return guarded([&] {
           if (binary) dc->send(reinterpret_cast<const std::byte *>(data), size);
           else dc->send(std::string(reinterpret_cast<const char *>(data), size));
         }) == 0;
}

bool lsp_channel_open(lsp_publisher *publisher, lsp_channel channel) {
  if (channel < 0 || channel >= LSP_CHANNEL_COUNT) return false;
  auto dc = publisher->channel(channel);
  return dc && dc->isOpen();
}

int lsp_open_channel(lsp_publisher *publisher, lsp_channel channel) {
  int optional = int(channel) - int(std::size(kChannels));
  if (optional < 0 || optional >= int(std::size(kOptionalChannels))) {
    lastError = "not an optional channel";
    return -1;
  }
  std::lock_guard opening(publisher->openMutex);
  if (!publisher->live) {
    lastError = "closed";
    return -1;
  }
  if (publisher->channel(channel)) return 0;
  return guarded([&] {
    // With SCTP up, libdatachannel opens it in band (DCEP): the session's SDP already has its
    // application section, so no renegotiation, which auto-negotiation being off would not send.
    rtc::DataChannelInit init;
    auto dc = publisher->pc->createDataChannel(kOptionalChannels[optional].label, init);
    publisher->watch(dc, channel);
    std::lock_guard slot(publisher->channelMutex);
    publisher->channels[channel] = dc;
  });
}

int lsp_add_rdp_udp(lsp_publisher *publisher) {
  std::lock_guard opening(publisher->openMutex);
  if (!publisher->live) {
    lastError = "closed";
    return -1;
  }
  {
    std::lock_guard lock(publisher->rdpUdpMutex);
    if (publisher->rdpUdp) return 0;
  }
  return guarded([&] {
    rtc::Description::Video media(lobe_rdp_udp::kMid, rtc::Description::Direction::SendRecv);
    media.addVideoCodec(lobe_rdp_udp::kPayloadType, lobe_rdp_udp::kCodec);
    // Both directions' SSRCs: libdatachannel routes an incoming packet only by an SSRC listed in a
    // description, and the viewer answers with none of its own.
    media.addSSRC(lobe_rdp_udp::kPublisherSsrc, kCname);
    media.addSSRC(lobe_rdp_udp::kViewerSsrc, kCname);
    auto track = publisher->pc->addTrack(media);
    track->onMessage(
        [publisher](rtc::binary packet) {
          const uint8_t *payload = nullptr;
          size_t length = 0;
          if (!publisher->live || !publisher->callbacks.on_rdp_udp) return;
          if (lobe_rdp_udp::Unwrap(packet.data(), packet.size(), &payload, &length))
            publisher->callbacks.on_rdp_udp(publisher->callbacks.user, payload, length);
        },
        nullptr);
    {
      std::lock_guard lock(publisher->rdpUdpMutex);
      publisher->rdpUdp = track;
    }
    // Auto-negotiation is off: the new section goes out in an offer of our own. Not stored as added
    // when that fails, so a later call tries again rather than taking it as done.
    try {
      publisher->pc->setLocalDescription();
    } catch (...) {
      std::lock_guard lock(publisher->rdpUdpMutex);
      publisher->rdpUdp.reset();
      throw;
    }
  });
}

bool lsp_send_rdp_udp(lsp_publisher *publisher, const uint8_t *data, size_t size) {
  if (!publisher->live || size == 0 || size > lobe_rdp_udp::kMaxDatagram) return false;
  std::lock_guard lock(publisher->rdpUdpMutex);
  if (!publisher->rdpUdp || !publisher->rdpUdp->isOpen()) return false;
  auto packet = lobe_rdp_udp::Wrap(lobe_rdp_udp::kPublisherSsrc, publisher->rdpUdpSequence++, data, size);
  bool sent = false;
  guarded([&] { sent = publisher->rdpUdp->send(packet.data(), packet.size()); });
  return sent;
}

bool lsp_rdp_udp_open(lsp_publisher *publisher) {
  std::lock_guard lock(publisher->rdpUdpMutex);
  return publisher->rdpUdp && publisher->rdpUdp->isOpen();
}

bool lsp_video_open(lsp_publisher *publisher) { return publisher->video && publisher->video->isOpen(); }

int lsp_selected_pair(lsp_publisher *publisher, char *local, size_t localSize, char *remote, size_t remoteSize) {
  rtc::Candidate localCandidate, remoteCandidate;
  if (!publisher->pc->getSelectedCandidatePair(&localCandidate, &remoteCandidate)) return -1;
  std::snprintf(local, localSize, "%s", std::string(localCandidate).c_str());
  std::snprintf(remote, remoteSize, "%s", std::string(remoteCandidate).c_str());
  return 0;
}

void lsp_init_logger(int level, void (*on_line)(const char *message)) {
  // To stderr: stdout may carry the caller's own protocol.
  rtc::InitLogger(rtc::LogLevel(level), [on_line](rtc::LogLevel, std::string message) {
    std::fprintf(stderr, "rtc: %s\n", message.c_str());
    if (on_line) on_line(message.c_str());
  });
}

const char *lsp_last_error(void) { return lastError.c_str(); }

void lsp_close(lsp_publisher *publisher) {
  publisher->live = false;
  guarded([&] { publisher->pc->close(); });
}

void lsp_destroy(lsp_publisher *publisher) {
  lsp_close(publisher);
  // resetCallbacks waits for a callback in flight, so none reaches "user" after this returns.
  std::vector<std::shared_ptr<rtc::DataChannel>> channels;
  for (int index = 0; index < LSP_CHANNEL_COUNT; index++) channels.push_back(publisher->channel(index));
  std::shared_ptr<rtc::Track> rdpUdp;
  {
    std::lock_guard lock(publisher->rdpUdpMutex);
    rdpUdp = std::move(publisher->rdpUdp);
  }
  guarded([&] {
    if (rdpUdp) rdpUdp->resetCallbacks();
    for (auto &channel : channels)
      if (channel) channel->resetCallbacks();
    if (publisher->video) publisher->video->resetCallbacks();
    if (publisher->audio) publisher->audio->resetCallbacks();
    publisher->pc->resetCallbacks();
  });
  channels.clear();
  rdpUdp.reset();
  {
    std::lock_guard slot(publisher->channelMutex);
    for (auto &channel : publisher->channels) channel.reset();
  }
  publisher->video.reset();
  publisher->audio.reset();
  publisher->pc.reset();
  delete publisher;
}

} // extern "C"
