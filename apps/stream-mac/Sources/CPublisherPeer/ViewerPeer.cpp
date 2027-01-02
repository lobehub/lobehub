#include "ViewerPeer.h"
#include "RdpUdpRtp.h"

#include <rtc/rtc.hpp>

#include <atomic>
#include <cstdio>
#include <cstring>
#include <memory>
#include <mutex>
#include <string>

namespace {

constexpr const char *kLabels[LSP_CHANNEL_COUNT] = {"clipboard", "control", "files", "input", "pointer", "stats", "rdp-v1"};

thread_local std::string viewerError;

const char *viewerStateName(rtc::PeerConnection::State state) {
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

template <typename F> int viewerGuarded(F &&body) {
  try {
    body();
    return 0;
  } catch (const std::exception &error) {
    viewerError = error.what();
    return -1;
  }
}

} // namespace

struct lsv_viewer {
  lsv_callbacks callbacks;
  std::shared_ptr<rtc::PeerConnection> pc;
  std::shared_ptr<rtc::Track> video;
  std::shared_ptr<rtc::Track> audio;
  /** The publisher's rdp-udp track, and the next sequence number on it. */
  std::shared_ptr<rtc::Track> rdpUdp;
  uint16_t rdpUdpSequence = 0;
  std::shared_ptr<rtc::DataChannel> channels[LSP_CHANNEL_COUNT];
  std::mutex mutex;
  std::atomic<bool> live{true};
};

extern "C" {

lsv_viewer *lsv_create(const lsp_ice_server *servers, int count, const char *bindAddress, lsv_callbacks callbacks) {
  auto *viewer = new lsv_viewer();
  viewer->callbacks = callbacks;
  int rc = viewerGuarded([&] {
    rtc::Configuration config;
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
    viewer->pc = pc;

    pc->onLocalDescription([viewer](rtc::Description description) {
      if (!viewer->live || !viewer->callbacks.on_local_description) return;
      std::string sdp = std::string(description), type = description.typeString();
      viewer->callbacks.on_local_description(viewer->callbacks.user, sdp.c_str(), type.c_str());
    });
    pc->onLocalCandidate([viewer](rtc::Candidate candidate) {
      if (!viewer->live || !viewer->callbacks.on_local_candidate) return;
      std::string line = std::string(candidate), mid = candidate.mid();
      viewer->callbacks.on_local_candidate(viewer->callbacks.user, line.c_str(), mid.c_str());
    });
    pc->onStateChange([viewer](rtc::PeerConnection::State state) {
      if (viewer->live && viewer->callbacks.on_state) viewer->callbacks.on_state(viewer->callbacks.user, viewerStateName(state));
    });
    pc->onDataChannel([viewer](std::shared_ptr<rtc::DataChannel> channel) {
      int index = -1;
      for (int i = 0; i < LSP_CHANNEL_COUNT; i++)
        if (channel->label() == kLabels[i]) index = i;
      if (index < 0) return;
      {
        std::lock_guard<std::mutex> lock(viewer->mutex);
        viewer->channels[index] = channel;
      }
      auto channelId = lsp_channel(index);
      // onOpen and the isOpen check below can both see the opening; report it once.
      auto once = std::make_shared<std::atomic<bool>>(false);
      auto opened = [viewer, channelId, once] {
        if (once->exchange(true)) return;
        if (viewer->live && viewer->callbacks.on_channel_open) viewer->callbacks.on_channel_open(viewer->callbacks.user, channelId);
      };
      channel->onClosed([viewer, channelId] {
        if (viewer->live && viewer->callbacks.on_channel_close) viewer->callbacks.on_channel_close(viewer->callbacks.user, channelId);
      });
      channel->onOpen(opened);
      if (channel->isOpen()) opened();
      channel->onMessage(
          [viewer, channelId](rtc::binary data) {
            if (viewer->live && viewer->callbacks.on_channel_message)
              viewer->callbacks.on_channel_message(viewer->callbacks.user, channelId,
                                                   reinterpret_cast<const uint8_t *>(data.data()), data.size(), true);
          },
          [viewer, channelId](rtc::string text) {
            if (viewer->live && viewer->callbacks.on_channel_message)
              viewer->callbacks.on_channel_message(viewer->callbacks.user, channelId,
                                                   reinterpret_cast<const uint8_t *>(text.data()), text.size(), false);
          });
    });
    pc->onTrack([viewer](std::shared_ptr<rtc::Track> track) {
      // Its own: never the video track, whose RTCP (NACK, PLI) must not go there.
      if (track->mid() == lobe_rdp_udp::kMid) {
        {
          std::lock_guard<std::mutex> lock(viewer->mutex);
          viewer->rdpUdp = track;
        }
        track->onMessage(
            [viewer](rtc::binary packet) {
              const uint8_t *payload = nullptr;
              size_t length = 0;
              if (!viewer->live || !viewer->callbacks.on_rdp_udp) return;
              if (lobe_rdp_udp::Unwrap(packet.data(), packet.size(), &payload, &length))
                viewer->callbacks.on_rdp_udp(viewer->callbacks.user, payload, length);
            },
            nullptr);
        auto once = std::make_shared<std::atomic<bool>>(false);
        auto opened = [viewer, once] {
          if (once->exchange(true)) return;
          if (viewer->live && viewer->callbacks.on_rdp_udp_open) viewer->callbacks.on_rdp_udp_open(viewer->callbacks.user);
        };
        track->onOpen(opened);
        if (track->isOpen()) opened();
        return;
      }
      auto media = track->mid() == "audio" ? LSV_MEDIA_AUDIO : LSV_MEDIA_VIDEO;
      {
        std::lock_guard<std::mutex> lock(viewer->mutex);
        (media == LSV_MEDIA_AUDIO ? viewer->audio : viewer->video) = track;
      }
      // Sends receiver reports; RTP still reaches onMessage.
      track->setMediaHandler(std::make_shared<rtc::RtcpReceivingSession>());
      track->onMessage(
          [viewer, media](rtc::binary data) {
            if (viewer->live && viewer->callbacks.on_rtp)
              viewer->callbacks.on_rtp(viewer->callbacks.user, media, reinterpret_cast<const uint8_t *>(data.data()), data.size());
          },
          nullptr);
      auto once = std::make_shared<std::atomic<bool>>(false);
      auto opened = [viewer, media, once] {
        if (once->exchange(true)) return;
        if (viewer->live && viewer->callbacks.on_media_open) viewer->callbacks.on_media_open(viewer->callbacks.user, media);
      };
      track->onOpen(opened);
      if (track->isOpen()) opened();
    });
  });
  if (rc != 0) {
    delete viewer;
    return nullptr;
  }
  return viewer;
}

int lsv_set_remote_description(lsv_viewer *viewer, const char *sdp, const char *type) {
  return viewerGuarded([&] { viewer->pc->setRemoteDescription(rtc::Description(std::string(sdp), std::string(type))); });
}

int lsv_add_remote_candidate(lsv_viewer *viewer, const char *candidate, const char *mid) {
  return viewerGuarded([&] { viewer->pc->addRemoteCandidate(rtc::Candidate(std::string(candidate), std::string(mid))); });
}

bool lsv_send(lsv_viewer *viewer, lsp_channel channel, const uint8_t *data, size_t size, bool binary) {
  std::shared_ptr<rtc::DataChannel> target;
  {
    std::lock_guard<std::mutex> lock(viewer->mutex);
    target = viewer->channels[channel];
  }
  if (!target || !target->isOpen()) return false;
  bool sent = false;
  viewerGuarded([&] {
    if (binary) sent = target->send(reinterpret_cast<const std::byte *>(data), size);
    else sent = target->send(std::string(reinterpret_cast<const char *>(data), size));
  });
  return sent;
}

bool lsv_channel_open(lsv_viewer *viewer, lsp_channel channel) {
  std::lock_guard<std::mutex> lock(viewer->mutex);
  return viewer->channels[channel] && viewer->channels[channel]->isOpen();
}

bool lsv_send_video_rtcp(lsv_viewer *viewer, const uint8_t *data, size_t size) {
  std::shared_ptr<rtc::Track> track;
  {
    std::lock_guard<std::mutex> lock(viewer->mutex);
    track = viewer->video;
  }
  if (!track || !track->isOpen()) return false;
  bool sent = false;
  viewerGuarded([&] { sent = track->send(reinterpret_cast<const std::byte *>(data), size); });
  return sent;
}

bool lsv_send_rdp_udp(lsv_viewer *viewer, const uint8_t *data, size_t size) {
  if (!viewer->live || size == 0 || size > lobe_rdp_udp::kMaxDatagram) return false;
  std::shared_ptr<rtc::Track> track;
  uint16_t sequence = 0;
  {
    // Not held while sending: onTrack, on libdatachannel's thread, takes it too.
    std::lock_guard<std::mutex> lock(viewer->mutex);
    track = viewer->rdpUdp;
    sequence = viewer->rdpUdpSequence++;
  }
  if (!track || !track->isOpen()) return false;
  auto packet = lobe_rdp_udp::Wrap(lobe_rdp_udp::kViewerSsrc, sequence, data, size);
  bool sent = false;
  viewerGuarded([&] { sent = track->send(packet.data(), packet.size()); });
  return sent;
}

bool lsv_rdp_udp_open(lsv_viewer *viewer) {
  std::lock_guard<std::mutex> lock(viewer->mutex);
  return viewer->rdpUdp && viewer->rdpUdp->isOpen();
}

bool lsv_video_open(lsv_viewer *viewer) {
  std::lock_guard<std::mutex> lock(viewer->mutex);
  return viewer->video && viewer->video->isOpen();
}

int lsv_selected_pair(lsv_viewer *viewer, char *local, size_t localSize, char *remote, size_t remoteSize) {
  rtc::Candidate localCandidate, remoteCandidate;
  if (!viewer->pc->getSelectedCandidatePair(&localCandidate, &remoteCandidate)) return -1;
  std::snprintf(local, localSize, "%s", std::string(localCandidate).c_str());
  std::snprintf(remote, remoteSize, "%s", std::string(remoteCandidate).c_str());
  return 0;
}

void lsv_close(lsv_viewer *viewer) {
  viewer->live = false;
  viewerGuarded([&] { viewer->pc->close(); });
}

void lsv_destroy(lsv_viewer *viewer) {
  lsv_close(viewer);
  // resetCallbacks waits for a callback in flight, so none reaches "user" after this returns.
  viewerGuarded([&] {
    std::lock_guard<std::mutex> lock(viewer->mutex);
    for (auto &channel : viewer->channels)
      if (channel) channel->resetCallbacks();
    if (viewer->video) viewer->video->resetCallbacks();
    if (viewer->audio) viewer->audio->resetCallbacks();
    if (viewer->rdpUdp) viewer->rdpUdp->resetCallbacks();
  });
  viewerGuarded([&] { viewer->pc->resetCallbacks(); });
  for (auto &channel : viewer->channels) channel.reset();
  viewer->video.reset();
  viewer->audio.reset();
  viewer->rdpUdp.reset();
  viewer->pc.reset();
  delete viewer;
}

} // extern "C"
