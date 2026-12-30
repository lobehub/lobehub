#include <gtest/gtest.h>

#include <chrono>
#include <condition_variable>
#include <deque>
#include <functional>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

#include "PublisherPeer.h"
#include "ViewerPeer.h"

// The rdp-udp track between the publisher's and the viewer's own peers on 127.0.0.1: added by a new
// offer once connected, datagrams byte for byte both ways, and the stream as it was around it.

using namespace std::chrono_literals;
using Bytes = std::vector<uint8_t>;

namespace {

struct Rig {
  std::mutex mutex;
  std::condition_variable changed;
  // Signals go through one thread of their own, as the gateway would carry them, never from inside
  // libdatachannel's callbacks.
  std::deque<std::function<void()>> signals;
  std::thread signaling;
  bool stopping = false;

  std::vector<std::string> offers;
  bool controlOpen = false;
  bool rdpUdpOpen = false;
  int keyframeRequests = 0;
  int videoPackets = 0;
  int audioPackets = 0;
  std::vector<std::string> controlMessages;
  std::vector<Bytes> atPublisher, atViewer;

  lsp_publisher *publisher = nullptr;
  lsv_viewer *viewer = nullptr;

  template <typename F> void Change(F f) {
    std::lock_guard<std::mutex> lock(mutex);
    f();
    changed.notify_all();
  }
  template <typename P> bool WaitFor(P predicate, std::chrono::milliseconds limit = 8s) {
    std::unique_lock<std::mutex> lock(mutex);
    return changed.wait_for(lock, limit, predicate);
  }
  void Signal(std::function<void()> f) { Change([&] { signals.push_back(std::move(f)); }); }

  Rig() {
    signaling = std::thread([this] {
      for (;;) {
        std::function<void()> next;
        {
          std::unique_lock<std::mutex> lock(mutex);
          changed.wait(lock, [&] { return stopping || !signals.empty(); });
          if (stopping) return;
          next = std::move(signals.front());
          signals.pop_front();
        }
        next();
      }
    });
    lsp_callbacks p{};
    p.user = this;
    p.on_local_description = [](void *user, const char *sdp, const char *type) {
      auto *rig = static_cast<Rig *>(user);
      std::string s = sdp, t = type;
      rig->Change([&] { rig->offers.push_back(s); });
      rig->Signal([rig, s, t] { lsv_set_remote_description(rig->viewer, s.c_str(), t.c_str()); });
    };
    p.on_local_candidate = [](void *user, const char *candidate, const char *mid) {
      auto *rig = static_cast<Rig *>(user);
      std::string c = candidate, m = mid;
      rig->Signal([rig, c, m] { lsv_add_remote_candidate(rig->viewer, c.c_str(), m.c_str()); });
    };
    p.on_keyframe_request = [](void *user) {
      auto *rig = static_cast<Rig *>(user);
      rig->Change([&] { rig->keyframeRequests++; });
    };
    p.on_rdp_udp = [](void *user, const uint8_t *data, size_t size) {
      auto *rig = static_cast<Rig *>(user);
      rig->Change([&] { rig->atPublisher.emplace_back(data, data + size); });
    };
    publisher = lsp_create(nullptr, 0, "127.0.0.1", p);

    lsv_callbacks v{};
    v.user = this;
    v.on_local_description = [](void *user, const char *sdp, const char *type) {
      auto *rig = static_cast<Rig *>(user);
      std::string s = sdp, t = type;
      rig->Signal([rig, s, t] { lsp_set_remote_description(rig->publisher, s.c_str(), t.c_str()); });
    };
    v.on_local_candidate = [](void *user, const char *candidate, const char *mid) {
      auto *rig = static_cast<Rig *>(user);
      std::string c = candidate, m = mid;
      rig->Signal([rig, c, m] { lsp_add_remote_candidate(rig->publisher, c.c_str(), m.c_str()); });
    };
    v.on_channel_open = [](void *user, lsp_channel channel) {
      auto *rig = static_cast<Rig *>(user);
      if (channel == LSP_CHANNEL_CONTROL) rig->Change([&] { rig->controlOpen = true; });
    };
    v.on_channel_message = [](void *user, lsp_channel channel, const uint8_t *data, size_t size, bool) {
      auto *rig = static_cast<Rig *>(user);
      if (channel == LSP_CHANNEL_CONTROL) rig->Change([&] { rig->controlMessages.emplace_back(reinterpret_cast<const char *>(data), size); });
    };
    v.on_rtp = [](void *user, lsv_media media, const uint8_t *data, size_t size) {
      auto *rig = static_cast<Rig *>(user);
      // RTP of the main H.264 stream (payload 96), not RTCP.
      if (media == LSV_MEDIA_VIDEO && size > 12 && (data[1] & 0x7f) == 96) rig->Change([&] { rig->videoPackets++; });
      if (media == LSV_MEDIA_AUDIO && size > 12 && (data[1] & 0x7f) == 111) rig->Change([&] { rig->audioPackets++; });
    };
    v.on_rdp_udp_open = [](void *user) {
      auto *rig = static_cast<Rig *>(user);
      rig->Change([&] { rig->rdpUdpOpen = true; });
    };
    v.on_rdp_udp = [](void *user, const uint8_t *data, size_t size) {
      auto *rig = static_cast<Rig *>(user);
      rig->Change([&] { rig->atViewer.emplace_back(data, data + size); });
    };
    viewer = lsv_create(nullptr, 0, "127.0.0.1", v);
  }
  ~Rig() {
    Change([&] { stopping = true; });
    signaling.join();
    if (viewer) lsv_destroy(viewer);
    if (publisher) lsp_destroy(publisher);
  }
  void Connect() {
    ASSERT_NE(publisher, nullptr) << lsp_last_error();
    ASSERT_NE(viewer, nullptr);
    ASSERT_EQ(lsp_start(publisher), 0) << lsp_last_error();
    ASSERT_TRUE(WaitFor([&] { return controlOpen; })) << "never connected";
    ASSERT_TRUE(WaitFor([&] { return lsp_video_open(publisher) && lsv_video_open(viewer); }));
  }
  void SendVideo() {
    // One small IDR access unit, AVCC (4-byte length).
    const Bytes unit = {0, 0, 0, 5, 0x65, 1, 2, 3, 4};
    lsp_send_video(publisher, LSP_CODEC_H264, unit.data(), unit.size(), 0);
  }
};

Bytes Datagram(size_t size, uint8_t seed) {
  Bytes out(size);
  for (size_t i = 0; i < size; i++) out[i] = uint8_t(seed + i * 7);
  return out;
}

}  // namespace

TEST(RdpUdpPeer, IsOnlyThereOnceAdded) {
  Rig rig;
  rig.Connect();
  ASSERT_EQ(rig.offers.size(), 1u);
  EXPECT_EQ(rig.offers[0].find("rdp-udp"), std::string::npos) << "an older viewer is never offered it";
  const Bytes datagram = Datagram(100, 1);
  EXPECT_FALSE(lsp_send_rdp_udp(rig.publisher, datagram.data(), datagram.size()));
  EXPECT_FALSE(lsv_send_rdp_udp(rig.viewer, datagram.data(), datagram.size()));
  EXPECT_FALSE(lsv_rdp_udp_open(rig.viewer));
}

TEST(RdpUdpPeer, AddsTheTrackByANewOfferAndCarriesDatagramsBothWaysExactly) {
  Rig rig;
  rig.Connect();
  rig.SendVideo();
  ASSERT_TRUE(rig.WaitFor([&] { return rig.videoPackets > 0; }));

  ASSERT_EQ(lsp_add_rdp_udp(rig.publisher), 0) << lsp_last_error();
  ASSERT_TRUE(rig.WaitFor([&] { return rig.rdpUdpOpen; })) << "the viewer never opened it";
  ASSERT_TRUE(rig.WaitFor([&] { return lsp_rdp_udp_open(rig.publisher); }));
  ASSERT_EQ(rig.offers.size(), 2u);
  EXPECT_NE(rig.offers[1].find("a=mid:rdp-udp"), std::string::npos) << rig.offers[1];
  EXPECT_EQ(lsp_add_rdp_udp(rig.publisher), 0) << "a second call adds nothing";

  std::vector<Bytes> up = {Datagram(1, 3), Datagram(1232, 4), Datagram(LSP_RDP_UDP_MAX_DATAGRAM, 5)};
  std::vector<Bytes> down = {Datagram(64, 6), Datagram(1232, 7)};
  for (const auto &d : up) EXPECT_TRUE(lsv_send_rdp_udp(rig.viewer, d.data(), d.size()));
  for (const auto &d : down) EXPECT_TRUE(lsp_send_rdp_udp(rig.publisher, d.data(), d.size()));
  ASSERT_TRUE(rig.WaitFor([&] { return rig.atPublisher.size() >= up.size() && rig.atViewer.size() >= down.size(); }))
      << rig.atPublisher.size() << " up, " << rig.atViewer.size() << " down";
  EXPECT_EQ(rig.atPublisher, up);
  EXPECT_EQ(rig.atViewer, down);

  const Bytes tooBig = Datagram(LSP_RDP_UDP_MAX_DATAGRAM + 1, 8);
  EXPECT_FALSE(lsv_send_rdp_udp(rig.viewer, tooBig.data(), tooBig.size()));
  EXPECT_FALSE(lsp_send_rdp_udp(rig.publisher, tooBig.data(), tooBig.size()));

  // The stream as it was: video, the control channel, and the viewer's keyframe request on the
  // video track (not the new one).
  int before = 0;
  rig.WaitFor([&] { before = rig.videoPackets; return true; }, 0ms);
  rig.SendVideo();
  EXPECT_TRUE(rig.WaitFor([&] { return rig.videoPackets > before; })) << "video stopped after the new offer";
  const Bytes opus = {0xfc, 0xff, 0xfe};
  ASSERT_TRUE(rig.WaitFor([&] { return lsp_send_audio(rig.publisher, opus.data(), opus.size(), 0); }, 2s));
  EXPECT_TRUE(rig.WaitFor([&] { return rig.audioPackets > 0; })) << "sound stopped after the new offer";
  const std::string hello = R"({"type":"ping"})";
  EXPECT_TRUE(lsp_send(rig.publisher, LSP_CHANNEL_CONTROL, reinterpret_cast<const uint8_t *>(hello.data()), hello.size(), false));
  EXPECT_TRUE(rig.WaitFor([&] { return !rig.controlMessages.empty(); }));
  const uint8_t pli[12] = {0x81, 206, 0, 2, 0, 0, 0, 1, 0x4c, 0x4f, 0x42, 0x01};
  EXPECT_TRUE(lsv_send_video_rtcp(rig.viewer, pli, sizeof(pli)));
  EXPECT_TRUE(rig.WaitFor([&] { return rig.keyframeRequests > 0; })) << "the PLI went somewhere else";
}

TEST(RdpUdpPeer, AddsTheTrackRightAfterOpeningTheRdpChannel) {
  Rig rig;
  rig.Connect();
  ASSERT_EQ(lsp_open_channel(rig.publisher, LSP_CHANNEL_RDP), 0) << lsp_last_error();
  ASSERT_EQ(lsp_add_rdp_udp(rig.publisher), 0) << lsp_last_error();
  ASSERT_TRUE(rig.WaitFor([&] { return rig.rdpUdpOpen; })) << "the viewer never opened it";
  ASSERT_TRUE(rig.WaitFor([&] { return lsp_channel_open(rig.publisher, LSP_CHANNEL_RDP); }));
}

