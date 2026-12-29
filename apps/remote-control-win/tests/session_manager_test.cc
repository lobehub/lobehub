#include <gtest/gtest.h>

#include <atomic>
#include <chrono>
#include <condition_variable>
#include <mutex>
#include <nlohmann/json.hpp>
#include <string>
#include <vector>

#include "ViewerPeer.h"
#include "stream/SessionManager.h"

using namespace std::chrono_literals;
using nlohmann::json;
using namespace lobe;
using namespace lobe::stream;

namespace {

struct Waiter {
  std::mutex mutex;
  std::condition_variable changed;
  template <typename F> void Change(F f) {
    std::lock_guard<std::mutex> lock(mutex);
    f();
    changed.notify_all();
  }
  template <typename P> bool WaitFor(P predicate, std::chrono::milliseconds limit = 5s) {
    std::unique_lock<std::mutex> lock(mutex);
    return changed.wait_for(lock, limit, predicate);
  }
};

struct FakeCapture : Capture {
  Waiter *waiter;
  std::atomic<int> keyframes{0};
  std::atomic<uint32_t> bitrate{0};
  std::atomic<bool> closed{false};
  void RequestKeyframe() override { keyframes++; }
  void SetBitrate(uint32_t value) override { waiter->Change([&] { bitrate = value; }); }
  void Close() override { waiter->Change([&] { closed = true; }); }
};

struct FakePlatform : DesktopPlatform {
  Waiter waiter;
  std::vector<CaptureOptions> opened;
  std::function<void(EncodedFrame &&)> frames;
  FakeCapture *capture = nullptr;
  DisplayInfo MainDisplay() override { return {2560, 1440, 3840, 2160}; }
  std::optional<CursorShape> CurrentCursor() override { return CursorShape{"arrow", "QVJST1c=", 21, 32, 1, 1}; }
  std::unique_ptr<Capture> OpenDisplay(const CaptureOptions &options, std::function<void(EncodedFrame &&)> sink,
                                       std::function<void(std::string)>, std::string &) override {
    auto made = std::make_unique<FakeCapture>();
    made->waiter = &waiter;
    waiter.Change([&] {
      opened.push_back(options);
      frames = sink;
      capture = made.get();
    });
    return made;
  }
};

// A viewer on 127.0.0.1 and the gateway between it and the publisher's sessions.
struct Loopback {
  FakePlatform platform;
  Waiter waiter;
  std::vector<json> control;
  std::vector<gateway::StreamSignal> toViewer;
  std::vector<std::tuple<std::string, std::string, std::optional<std::string>>> consentAsked;
  std::function<void(stream::ConsentAnswer)> pendingConsent;
  std::atomic<int> rtpPackets{0};
  bool controlOpen = false;
  std::string sessionId = "s-123456789";
  std::unique_ptr<SessionManager> sessions;
  lsv_viewer *viewer = nullptr;

  explicit Loopback(SessionTiming timing = {}) {
    SessionManager::Handlers handlers;
    handlers.send = [this](gateway::StreamSignal signal) { OnPublisherSignal(signal); };
    handlers.requestConsent = [this](const std::string &peer, const std::string &name, const std::optional<std::string> &credential,
                                     std::function<void(stream::ConsentAnswer)> answer) {
      waiter.Change([&] {
        consentAsked.emplace_back(peer, name, credential);
        pendingConsent = answer;
      });
    };
    sessions = std::make_unique<SessionManager>(platform, handlers, timing, "127.0.0.1");
    lsv_callbacks callbacks{};
    callbacks.user = this;
    callbacks.on_local_description = [](void *user, const char *sdp, const char *type) {
      static_cast<Loopback *>(user)->Deliver(type, json{{"sdp", sdp}, {"type", type}});
    };
    callbacks.on_local_candidate = [](void *user, const char *candidate, const char *mid) {
      static_cast<Loopback *>(user)->Deliver("candidate", json{{"candidate", candidate}, {"mid", mid}});
    };
    callbacks.on_channel_open = [](void *user, lsp_channel channel) {
      auto *self = static_cast<Loopback *>(user);
      if (channel == LSP_CHANNEL_CONTROL) self->waiter.Change([&] { self->controlOpen = true; });
    };
    callbacks.on_channel_message = [](void *user, lsp_channel channel, const uint8_t *data, size_t size, bool) {
      auto *self = static_cast<Loopback *>(user);
      if (channel != LSP_CHANNEL_CONTROL) return;
      auto message = json::parse(std::string(reinterpret_cast<const char *>(data), size));
      self->waiter.Change([&] { self->control.push_back(message); });
    };
    callbacks.on_rtp = [](void *user, lsv_media, const uint8_t *, size_t) {
      auto *self = static_cast<Loopback *>(user);
      self->waiter.Change([&] { self->rtpPackets++; });
    };
    viewer = lsv_create(nullptr, 0, "127.0.0.1", callbacks);
  }

  ~Loopback() {
    sessions.reset();
    lsv_destroy(viewer);
  }

  void Open() { sessions->Handle(gateway::StreamSignalDelivery{"mac", std::nullopt, "open", json(), std::nullopt, std::nullopt, sessionId}); }

  void Deliver(const std::string &kind, json payload) {
    sessions->Handle(gateway::StreamSignalDelivery{"mac", std::nullopt, kind, std::move(payload), std::nullopt, std::nullopt, sessionId});
  }

  bool answerOffers = true;
  void OnPublisherSignal(const gateway::StreamSignal &signal) {
    waiter.Change([&] { toViewer.push_back(signal); });
    if (!answerOffers) return;
    if (signal.kind == "offer") {
      lsv_set_remote_description(viewer, signal.payload["sdp"].get<std::string>().c_str(), "offer");
    } else if (signal.kind == "candidate") {
      lsv_add_remote_candidate(viewer, signal.payload["candidate"].get<std::string>().c_str(),
                               signal.payload["mid"].get<std::string>().c_str());
    }
  }

  void SendControl(const json &message) {
    std::string text = message.dump();
    lsv_send(viewer, LSP_CHANNEL_CONTROL, reinterpret_cast<const uint8_t *>(text.data()), text.size(), false);
  }

  void SendStats(const json &message) {
    std::string text = message.dump();
    lsv_send(viewer, LSP_CHANNEL_STATS, reinterpret_cast<const uint8_t *>(text.data()), text.size(), false);
  }

  bool WaitForControl(const std::string &type, json *found = nullptr, std::function<bool(const json &)> match = {}) {
    return waiter.WaitFor([&] {
      for (const auto &message : control) {
        if (message.value("type", "") == type && (!match || match(message))) {
          if (found) *found = message;
          return true;
        }
      }
      return false;
    });
  }

  void Connect() {
    Open();
    ASSERT_TRUE(waiter.WaitFor([&] { return controlOpen; }));
    SendControl({{"type", "hello"}, {"protocol", 1}, {"viewerName", "Mac"}, {"decoders", {{"h264", true}, {"hevc", true}}},
                 {"unattendedCredential", "cred"}, {"viewport", {{"width", 1512}, {"height", 982}}}});
  }
};

AvccAccessUnit Keyframe() {
  AvccAccessUnit unit;
  unit.key = true;
  unit.paramSets = {{0x67, 0x42, 0x00, 0x1f, 0xe9}, {0x68, 0xce, 0x3c, 0x80}};
  std::vector<uint8_t> idr(3000, 0xab);
  idr[0] = 0x65;
  uint32_t size = static_cast<uint32_t>(idr.size());
  unit.data = {static_cast<uint8_t>(size >> 24), static_cast<uint8_t>(size >> 16), static_cast<uint8_t>(size >> 8), static_cast<uint8_t>(size)};
  unit.data.insert(unit.data.end(), idr.begin(), idr.end());
  return unit;
}

}  // namespace

TEST(SessionManager, ShowsTheDesktopOnceThePersonAtThePcAllowsIt) {
  Loopback loop;
  loop.Connect();
  json sources;
  ASSERT_TRUE(loop.WaitForControl("sources", &sources));
  EXPECT_EQ(sources["platform"], "win32");
  EXPECT_EQ(sources["display"]["available"], true);
  ASSERT_TRUE(loop.waiter.WaitFor([&] { return !loop.sessions->Publishing().empty(); }));
  EXPECT_EQ(loop.sessions->Publishing()[0].viewerName, "Mac");
  EXPECT_FALSE(loop.sessions->Publishing()[0].source);

  loop.SendControl({{"type", "select"}, {"source", {{"kind", "display"}}}});
  ASSERT_TRUE(loop.WaitForControl("consent", nullptr, [](const json &m) { return m["state"] == "pending"; }));
  ASSERT_TRUE(loop.waiter.WaitFor([&] { return loop.pendingConsent != nullptr; }));
  EXPECT_EQ(loop.consentAsked[0], std::make_tuple(std::string("mac"), std::string("Mac"), std::optional<std::string>("cred")));
  loop.pendingConsent(stream::ConsentAnswer{true, std::string("issued")});
  ASSERT_TRUE(loop.WaitForControl("consent", nullptr, [](const json &m) { return m["state"] == "granted"; }));
  json credential;
  ASSERT_TRUE(loop.WaitForControl("unattended-credential", &credential));
  EXPECT_EQ(credential["credential"], "issued");

  ASSERT_TRUE(loop.platform.waiter.WaitFor([&] { return !loop.platform.opened.empty(); }));
  // 127.0.0.1 is no LAN, so the picture fits the viewer's screen at the internet bitrate.
  EXPECT_EQ(loop.platform.opened[0].width, 1512);
  EXPECT_EQ(loop.platform.opened[0].height, 850);
  EXPECT_EQ(loop.platform.opened[0].bitrate, 12'000'000u);
  ASSERT_TRUE(loop.waiter.WaitFor([&] {
    auto publishing = loop.sessions->Publishing();
    return !publishing.empty() && publishing[0].source && publishing[0].source->kind == "display";
  }));

  EncodedFrame frame{Keyframe(), 1000, 2000, 1512, 850};
  loop.platform.frames(std::move(frame));
  json selected;
  ASSERT_TRUE(loop.WaitForControl("selected", &selected));
  EXPECT_EQ(selected["codec"], "h264");
  EXPECT_EQ(selected["width"], 1512);
  EXPECT_EQ(selected["source"]["kind"], "display");
  ASSERT_TRUE(loop.waiter.WaitFor([&] { return loop.rtpPackets > 0; }));
  // The viewer draws the pointer: its shape comes once, sized against the display's width in points.
  json cursor;
  ASSERT_TRUE(loop.WaitForControl("cursor", &cursor));
  EXPECT_EQ(cursor["id"], "arrow");
  EXPECT_EQ(cursor["png"], "QVJST1c=");
  EXPECT_EQ(cursor["sourceWidth"], 2560);

  loop.SendStats({{"t", "rx"}, {"delayGradientMs", 0}, {"intervalMs", 100}, {"lost", 50}, {"receivedBytes", 1000}, {"receivedPackets", 50}});
  ASSERT_TRUE(loop.platform.waiter.WaitFor([&] { return loop.platform.capture->bitrate.load() == 10'200'000u; }));

  loop.Deliver("close", json());
  ASSERT_TRUE(loop.platform.waiter.WaitFor([&] { return loop.platform.capture->closed.load(); }));
  EXPECT_TRUE(loop.sessions->Publishing().empty());
}

TEST(SessionManager, OpensNothingWhenThePersonAtThePcSaysNo) {
  Loopback loop;
  loop.Connect();
  ASSERT_TRUE(loop.WaitForControl("sources"));
  loop.SendControl({{"type", "select"}, {"source", {{"kind", "display"}}}});
  ASSERT_TRUE(loop.waiter.WaitFor([&] { return loop.pendingConsent != nullptr; }));
  loop.pendingConsent(stream::ConsentAnswer{false, std::nullopt});
  ASSERT_TRUE(loop.WaitForControl("consent", nullptr, [](const json &m) { return m["state"] == "denied"; }));
  json error;
  ASSERT_TRUE(loop.WaitForControl("error", &error));
  EXPECT_EQ(error["code"], "consent_denied");
  EXPECT_TRUE(loop.platform.opened.empty());
}

TEST(SessionManager, StreamsOnlyTheDesktop) {
  Loopback loop;
  loop.Connect();
  ASSERT_TRUE(loop.WaitForControl("sources"));
  loop.SendControl({{"type", "select"}, {"source", {{"kind", "window"}, {"windowId", 4}}}});
  json error;
  ASSERT_TRUE(loop.WaitForControl("error", &error));
  EXPECT_EQ(error["code"], "source_unavailable");
  EXPECT_TRUE(loop.consentAsked.empty());
}

TEST(SessionManager, EndsASessionThatNeverConnects) {
  SessionTiming timing;
  timing.connectTimeout = 300ms;
  Loopback loop(timing);
  loop.answerOffers = false;
  loop.Open();
  ASSERT_TRUE(loop.waiter.WaitFor([&] {
    for (const auto &signal : loop.toViewer)
      if (signal.kind == "close") return true;
    return false;
  }));
  EXPECT_EQ(loop.toViewer.front().kind, "offer");
}

TEST(SessionManager, TellsTheViewerWhenThePcEndsIt) {
  Loopback loop;
  loop.Connect();
  ASSERT_TRUE(loop.WaitForControl("sources"));
  loop.sessions->End(loop.sessionId);
  ASSERT_TRUE(loop.waiter.WaitFor([&] {
    for (const auto &signal : loop.toViewer)
      if (signal.kind == "close" && signal.targetDeviceId == "mac") return true;
    return false;
  }));
  EXPECT_TRUE(loop.sessions->Publishing().empty());
}
