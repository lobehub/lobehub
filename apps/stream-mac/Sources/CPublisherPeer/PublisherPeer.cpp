#include "PublisherPeer.h"

#include <rtc/rtc.hpp>

#include <atomic>
#include <cmath>
#include <cstdio>
#include <memory>
#include <mutex>
#include <string>

namespace {

constexpr const char *kCname = "lobe-stream";
constexpr const char *kVideoMid = "video";
constexpr const char *kAudioMid = "audio";
constexpr int kPayloadH264 = 96;
constexpr int kPayloadH265 = 98;
constexpr int kPayloadOpus = 111;
constexpr uint32_t kSsrcs[2] = {0x4c4f4201, 0x4c4f4202};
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
constexpr ChannelSpec kChannels[LSP_CHANNEL_COUNT] = {
    {"clipboard", false}, {"control", false}, {"files", false},
    {"input", false},     {"pointer", true},  {"stats", true},
};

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

/** Scans a (compound) RTCP packet for a keyframe request: PLI or FIR (rtp/rtcp.ts parseFeedback). */
bool requestsKeyframe(const rtc::binary &message) {
  const auto *bytes = reinterpret_cast<const uint8_t *>(message.data());
  size_t size = message.size();
  for (size_t offset = 0; offset + 4 <= size;) {
    size_t length = ((size_t(bytes[offset + 2]) << 8 | bytes[offset + 3]) + 1) * 4;
    if (bytes[offset] >> 6 != 2 || offset + length > size) break;
    uint8_t fmt = bytes[offset] & 0x1f;
    if (bytes[offset + 1] == 206 && (fmt == 1 || fmt == 4)) return true;
    offset += length;
  }
  return false;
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
  std::shared_ptr<rtc::DataChannel> channels[LSP_CHANNEL_COUNT];
  // One config per codec, kept for the session: a fresh config would restart its SSRC's sequence
  // numbers, which the viewer's SRTP replay check takes for old packets and drops.
  std::shared_ptr<rtc::RtpPacketizationConfig> configs[2];
  std::shared_ptr<rtc::MediaHandler> packetizers[2];
  std::shared_ptr<rtc::RtpPacketizationConfig> current;
  int codec = -1;
  // Spreads a large IDR over a few milliseconds instead of one burst a congested hop would drop.
  double pacingBitsPerSecond = 60'000'000;
  std::mutex mutex;
  /** Cleared by lsp_close: callbacks check it, so none reaches a "user" being torn down. */
  std::atomic<bool> live{true};

  void attachPacketizer(int next) {
    if (!configs[next]) {
      configs[next] = std::make_shared<rtc::RtpPacketizationConfig>(
          kSsrcs[next], kCname, next == LSP_CODEC_H264 ? kPayloadH264 : kPayloadH265, 90'000);
    }
    if (!packetizers[next]) {
      std::shared_ptr<rtc::MediaHandler> packetizer;
      if (next == LSP_CODEC_H264) {
        packetizer = std::make_shared<rtc::H264RtpPacketizer>(rtc::NalUnit::Separator::Length,
                                                              configs[next], kMaxFragment);
      } else {
        packetizer = std::make_shared<rtc::H265RtpPacketizer>(rtc::NalUnit::Separator::Length,
                                                              configs[next], kMaxFragment);
      }
      packetizer->addToChain(std::make_shared<rtc::RtcpSrReporter>(configs[next]));
      packetizer->addToChain(std::make_shared<rtc::RtcpNackResponder>(kNackHistoryPackets));
      packetizer->addToChain(std::make_shared<rtc::PacingHandler>(pacingBitsPerSecond, kPacingInterval));
      packetizers[next] = packetizer;
    }
    video->setMediaHandler(packetizers[next]);
    current = configs[next];
    codec = next;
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
    publisher->video = pc->addTrack(video);
    publisher->video->onMessage(
        [publisher](rtc::binary message) {
          if (publisher->live && requestsKeyframe(message) && publisher->callbacks.on_keyframe_request)
            publisher->callbacks.on_keyframe_request(publisher->callbacks.user);
        },
        nullptr);
    publisher->attachPacketizer(LSP_CODEC_H264);

    // Audio needs no feedback: a lost 20 ms packet is concealed, never retransmitted.
    rtc::Description::Audio audio(kAudioMid, rtc::Description::Direction::SendOnly);
    audio.addOpusCodec(kPayloadOpus);
    audio.addSSRC(kAudioSsrc, kCname);
    publisher->audio = pc->addTrack(audio);
    publisher->audioConfig =
        std::make_shared<rtc::RtpPacketizationConfig>(kAudioSsrc, kCname, kPayloadOpus, 48'000);
    auto audioPacketizer = std::make_shared<rtc::RtpPacketizer>(publisher->audioConfig);
    audioPacketizer->addToChain(std::make_shared<rtc::RtcpSrReporter>(publisher->audioConfig));
    publisher->audio->setMediaHandler(audioPacketizer);

    for (int index = 0; index < LSP_CHANNEL_COUNT; index++) {
      rtc::DataChannelInit init;
      if (kChannels[index].lossy) {
        init.reliability.unordered = true;
        init.reliability.maxRetransmits = 0u;
      }
      auto channel = pc->createDataChannel(kChannels[index].label, init);
      auto name = lsp_channel(index);
      channel->onOpen([publisher, name] {
        if (publisher->live && publisher->callbacks.on_channel_open)
          publisher->callbacks.on_channel_open(publisher->callbacks.user, name);
      });
      channel->onMessage([publisher, name](rtc::message_variant message) {
        if (!publisher->live || !publisher->callbacks.on_channel_message) return;
        if (auto *text = std::get_if<std::string>(&message)) {
          publisher->callbacks.on_channel_message(publisher->callbacks.user, name,
                                                  reinterpret_cast<const uint8_t *>(text->data()),
                                                  text->size(), false);
        } else if (auto *bytes = std::get_if<rtc::binary>(&message)) {
          publisher->callbacks.on_channel_message(publisher->callbacks.user, name,
                                                  reinterpret_cast<const uint8_t *>(bytes->data()),
                                                  bytes->size(), true);
        }
      });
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
  if (publisher->codec == codec) return;
  guarded([&] { publisher->attachPacketizer(codec); });
}

void lsp_set_pacing(lsp_publisher *publisher, double bitsPerSecond) {
  std::lock_guard lock(publisher->mutex);
  if (bitsPerSecond == publisher->pacingBitsPerSecond) return;
  publisher->pacingBitsPerSecond = bitsPerSecond;
  publisher->packetizers[0].reset();
  publisher->packetizers[1].reset();
  if (publisher->codec >= 0) guarded([&] { publisher->attachPacketizer(publisher->codec); });
}

bool lsp_send_video(lsp_publisher *publisher, lsp_codec codec, const uint8_t *data, size_t size, int64_t captureUs) {
  std::lock_guard lock(publisher->mutex);
  if (!publisher->live || publisher->codec != codec || !publisher->video->isOpen()) return false;
  // The track's own result is not used: with pacing it reports false for every frame it queues.
  return guarded([&] {
           publisher->current->timestamp = rtpClock(captureUs, 0.09);
           publisher->video->send(reinterpret_cast<const std::byte *>(data), size);
         }) == 0;
}

bool lsp_send_audio(lsp_publisher *publisher, const uint8_t *data, size_t size, int64_t captureUs) {
  std::lock_guard lock(publisher->mutex);
  if (!publisher->live || !publisher->audio->isOpen()) return false;
  return guarded([&] {
           publisher->audioConfig->timestamp = rtpClock(captureUs, 0.048);
           publisher->audio->send(reinterpret_cast<const std::byte *>(data), size);
         }) == 0;
}

bool lsp_send(lsp_publisher *publisher, lsp_channel channel, const uint8_t *data, size_t size, bool binary) {
  if (channel < 0 || channel >= LSP_CHANNEL_COUNT) return false;
  auto &dc = publisher->channels[channel];
  if (!publisher->live || !dc || !dc->isOpen()) return false;
  return guarded([&] {
           if (binary) dc->send(reinterpret_cast<const std::byte *>(data), size);
           else dc->send(std::string(reinterpret_cast<const char *>(data), size));
         }) == 0;
}

bool lsp_channel_open(lsp_publisher *publisher, lsp_channel channel) {
  if (channel < 0 || channel >= LSP_CHANNEL_COUNT) return false;
  auto &dc = publisher->channels[channel];
  return dc && dc->isOpen();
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
  guarded([&] {
    for (auto &channel : publisher->channels)
      if (channel) channel->resetCallbacks();
    if (publisher->video) publisher->video->resetCallbacks();
    if (publisher->audio) publisher->audio->resetCallbacks();
    publisher->pc->resetCallbacks();
  });
  for (auto &channel : publisher->channels) channel.reset();
  publisher->video.reset();
  publisher->audio.reset();
  publisher->pc.reset();
  delete publisher;
}

} // extern "C"
