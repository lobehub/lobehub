#include <gtest/gtest.h>

#include <atomic>
#include <chrono>
#include <condition_variable>
#include <mutex>
#include <nlohmann/json.hpp>
#include <optional>
#include <string>
#include <thread>
#include <vector>

#include "ViewerPeer.h"
#include "stream/SessionManager.h"

using namespace std::chrono_literals;
using nlohmann::json;
using namespace lobe;
using namespace lobe::stream;

namespace {

using Bytes = std::vector<uint8_t>;

Bytes Packet(uint8_t op, uint32_t id, Bytes data = {}) {
  Bytes out = {op, uint8_t(id >> 24), uint8_t(id >> 16), uint8_t(id >> 8), uint8_t(id)};
  out.insert(out.end(), data.begin(), data.end());
  return out;
}

// Everything the threads report, under one lock the test waits on.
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
  std::atomic<bool> *closed;
  void RequestKeyframe() override {}
  void SetBitrate(uint32_t) override {}
  void Close() override { *closed = true; }
};

// Outlives the socket the tunnel drops, so the test can look at it after.
struct SocketState {
  RdpSocket::Events events;
  std::vector<Bytes> writes;
  bool closed = false;
};

struct FakeSocket : RdpSocket {
  Waiter *waiter;
  std::shared_ptr<SocketState> state;
  void Read() override {}
  void Write(Bytes bytes) override {
    waiter->Change([&] { state->writes.push_back(std::move(bytes)); });
  }
  void Close() override {
    waiter->Change([&] { state->closed = true; });
  }
};

// Remote Desktop on, a socket the test answers for it, and what the service would be told.
struct FakeRdp : RdpHost {
  Waiter *waiter;
  bool available = true;
  std::atomic<bool> atConsole{true};
  std::vector<bool> carrying;
  std::shared_ptr<SocketState> socket;
  bool Available() override { return available; }
  // The RDP-UDP sockets made, and what went to each.
  struct UdpState {
    RdpDatagramSocket::Events events;
    std::vector<Bytes> sent;
    bool closed = false;
  };
  struct FakeUdp : RdpDatagramSocket {
    Waiter *waiter;
    std::shared_ptr<UdpState> state;
    bool Send(std::vector<uint8_t> datagram) override {
      waiter->Change([&] { state->sent.push_back(std::move(datagram)); });
      return true;
    }
    void Close() override {
      waiter->Change([&] { state->closed = true; });
    }
  };
  std::vector<std::shared_ptr<UdpState>> udp;
  std::unique_ptr<RdpDatagramSocket> ConnectUdp(RdpDatagramSocket::Events events) override {
    auto made = std::make_unique<FakeUdp>();
    made->waiter = waiter;
    made->state = std::make_shared<UdpState>();
    made->state->events = std::move(events);
    waiter->Change([&] { udp.push_back(made->state); });
    return made;
  }
  std::unique_ptr<RdpSocket> Connect(RdpSocket::Events events) override {
    auto made = std::make_unique<FakeSocket>();
    made->waiter = waiter;
    made->state = std::make_shared<SocketState>();
    made->state->events = std::move(events);
    waiter->Change([&] { socket = made->state; });
    return made;
  }
  void Carrying(bool value) override {
    waiter->Change([&] { carrying.push_back(value); });
  }
  bool AtConsole() override { return atConsole; }
  std::string Account() override { return "someone@example.com"; }
  std::vector<int> frameRates;
  bool SetsFrameRate() override { return true; }
  bool SetFrameRate(int fps) override {
    waiter->Change([&] { frameRates.push_back(fps); });
    return true;
  }
  struct DropAsked {
    int x, y;
    std::vector<std::string> names;
  };
  std::vector<DropAsked> drops;
  std::vector<std::pair<double, double>> hovers;
  // What the Remote Desktop session has under a hovered point; nothing when it cannot be told.
  std::optional<DropTarget> hoverAnswer = DropTarget{true, std::string("Notepad"), PictureRect{0.25, 0.5, 0.5, 0.25}};
  struct DragOutCall {
    int x, y;
    uint32_t id;
  };
  std::vector<DragOutCall> dragOuts;
  void DragOut(int x, int y, uint32_t id, std::function<void(std::vector<DragFile>)> files,
               std::function<void(bool, std::string)> copied) override {
    waiter->Change([&] { dragOuts.push_back({x, y, id}); });
    // Answered from threads of their own, files first, as the catcher's two lines come.
    std::thread([files, copied] {
      files({{"a.jpg", 12, false}, {"Photos", 0, true}});
      copied(true, "");
    }).detach();
  }
  void Drop(int x, int y, std::vector<std::string> names, std::function<void(RdpDropOutcome)> done) override {
    waiter->Change([&] { drops.push_back({x, y, names}); });
    // From a thread of its own, as the PC's drop answers.
    std::thread([done] { done({true, ""}); }).detach();
  }
  void DropTargetAt(double x, double y, std::function<void(std::optional<DropTarget>)> done) override {
    std::optional<DropTarget> answer;
    waiter->Change([&] {
      hovers.emplace_back(x, y);
      answer = hoverAnswer;
    });
    // From a thread of its own, as the probe in that session answers.
    std::thread([done, answer] { done(answer); }).detach();
  }
};

struct FakePlatform : DesktopPlatform {
  Waiter *waiter;
  FakeRdp rdp;
  std::vector<std::unique_ptr<std::atomic<bool>>> captures;
  DisplayInfo MainDisplay() override { return {2560, 1440, 3840, 2160}; }
  RdpHost *Rdp() override { return &rdp; }
  std::unique_ptr<Capture> OpenDisplay(const CaptureOptions &, std::function<void(EncodedFrame &&)>, std::function<void(std::string)>,
                                       std::string &) override {
    auto made = std::make_unique<FakeCapture>();
    waiter->Change([&] {
      captures.push_back(std::make_unique<std::atomic<bool>>(false));
      made->closed = captures.back().get();
    });
    return made;
  }
  bool CaptureClosed(size_t index) { return index < captures.size() && captures[index]->load(); }
};

// A viewer on 127.0.0.1 allowed the desktop, with the gateway in between.
struct Loopback {
  Waiter waiter;
  FakePlatform platform;
  std::vector<json> control;
  std::vector<Bytes> rdp;
  bool controlOpen = false;
  bool rdpOpen = false;
  bool rdpUdpOpen = false;
  int offers = 0;
  std::vector<Bytes> rdpUdp;
  std::string sessionId = "s-rdp";
  std::unique_ptr<SessionManager> sessions;
  lsv_viewer *viewer = nullptr;
  // Held while the publisher's signals reach the viewer, and while the viewer goes: a signal (a
  // renegotiation's) can still be on its way at the end of a test.
  std::mutex viewerMutex;

  explicit Loopback(bool rdpAvailable = true) {
    platform.waiter = &waiter;
    platform.rdp.waiter = &waiter;
    platform.rdp.available = rdpAvailable;
    SessionManager::Handlers handlers;
    handlers.send = [this](gateway::StreamSignal signal) {
      std::lock_guard<std::mutex> lock(viewerMutex);
      if (!viewer) return;
      if (signal.kind == "offer") {
        waiter.Change([&] { offers++; });
        lsv_set_remote_description(viewer, signal.payload["sdp"].get<std::string>().c_str(), "offer");
      } else if (signal.kind == "candidate") {
        lsv_add_remote_candidate(viewer, signal.payload["candidate"].get<std::string>().c_str(),
                                 signal.payload["mid"].get<std::string>().c_str());
      }
    };
    handlers.requestConsent = [](const std::string &, const std::string &, const std::optional<std::string> &,
                                 std::function<void(ConsentAnswer)> answer) { answer(ConsentAnswer{true, std::nullopt}); };
    sessions = std::make_unique<SessionManager>(platform, handlers, SessionTiming{}, "127.0.0.1");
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
      self->waiter.Change([&] {
        if (channel == LSP_CHANNEL_CONTROL) self->controlOpen = true;
        if (channel == LSP_CHANNEL_RDP) self->rdpOpen = true;
      });
    };
    callbacks.on_channel_message = [](void *user, lsp_channel channel, const uint8_t *data, size_t size, bool binary) {
      auto *self = static_cast<Loopback *>(user);
      if (channel == LSP_CHANNEL_RDP && binary) {
        self->waiter.Change([&] { self->rdp.emplace_back(data, data + size); });
      } else if (channel == LSP_CHANNEL_CONTROL && !binary) {
        auto message = json::parse(std::string(reinterpret_cast<const char *>(data), size));
        self->waiter.Change([&] { self->control.push_back(message); });
      }
    };
    callbacks.on_rdp_udp_open = [](void *user) {
      auto *self = static_cast<Loopback *>(user);
      self->waiter.Change([&] { self->rdpUdpOpen = true; });
    };
    callbacks.on_rdp_udp = [](void *user, const uint8_t *data, size_t size) {
      auto *self = static_cast<Loopback *>(user);
      self->waiter.Change([&] { self->rdpUdp.emplace_back(data, data + size); });
    };
    viewer = lsv_create(nullptr, 0, "127.0.0.1", callbacks);
  }

  ~Loopback() {
    // The viewer first: once it is gone no answer of its can reach the sessions as they go.
    {
      std::lock_guard<std::mutex> lock(viewerMutex);
      lsv_destroy(viewer);
      viewer = nullptr;
    }
    sessions.reset();
  }

  void Deliver(const std::string &kind, json payload) {
    sessions->Handle(gateway::StreamSignalDelivery{"mac", std::nullopt, kind, std::move(payload), std::nullopt, std::nullopt, sessionId});
  }

  void SendControl(const json &message) {
    std::string text = message.dump();
    lsv_send(viewer, LSP_CHANNEL_CONTROL, reinterpret_cast<const uint8_t *>(text.data()), text.size(), false);
  }

  void SendRdp(const Bytes &frame) { lsv_send(viewer, LSP_CHANNEL_RDP, frame.data(), frame.size(), true); }

  // Connected, hello said (taking RDP-UDP or not), the desktop selected and allowed, its capture open.
  void ShowDesktop(std::optional<bool> takesRdpUdp = std::nullopt) {
    Deliver("open", json());
    ASSERT_TRUE(waiter.WaitFor([&] { return controlOpen; }));
    if (takesRdpUdp) {
      SendControl({{"type", "hello"}, {"protocol", 1}, {"viewerName", "Mac"}, {"decoders", {{"h264", true}, {"hevc", false}}},
                   {"rdpUdp", *takesRdpUdp}});
    } else {
      SendControl({{"type", "hello"}, {"protocol", 1}, {"viewerName", "Mac"}, {"decoders", {{"h264", true}}}});
    }
    SendControl({{"type", "select"}, {"source", {{"kind", "display"}}}});
    ASSERT_TRUE(waiter.WaitFor([&] { return platform.captures.size() == 1; }));
  }
};

}  // namespace

TEST(RdpSession, CarriesRemoteDesktopInsteadOfTheStreamOnceTheViewerOpensIt) {
  Loopback loop;
  loop.ShowDesktop();
  // Offered only once the desktop is allowed.
  ASSERT_TRUE(loop.waiter.WaitFor([&] { return loop.rdpOpen; }));

  loop.SendRdp(Packet(1, 9));
  ASSERT_TRUE(loop.waiter.WaitFor([&] { return loop.platform.rdp.socket != nullptr; }));
  EXPECT_TRUE(loop.rdp.empty());
  loop.platform.rdp.socket->events.connected();
  ASSERT_TRUE(loop.waiter.WaitFor([&] { return !loop.rdp.empty(); }));
  EXPECT_EQ(loop.rdp[0], Packet(2, 9));
  // Capture stops while RDP shows the desktop, and the service is told to keep the session.
  ASSERT_TRUE(loop.waiter.WaitFor([&] { return loop.platform.CaptureClosed(0); }));
  EXPECT_EQ(loop.platform.rdp.carrying, std::vector<bool>{true});
  ASSERT_EQ(loop.sessions->Publishing().size(), 1u);
  EXPECT_TRUE(loop.sessions->Publishing()[0].source);

  loop.SendRdp(Packet(3, 9, Bytes{0x03, 0x00}));
  ASSERT_TRUE(loop.waiter.WaitFor([&] { return loop.platform.rdp.socket->writes.size() == 1; }));
  EXPECT_EQ(loop.platform.rdp.socket->writes[0], (Bytes{0x03, 0x00}));
  loop.platform.rdp.socket->events.written(true);
  ASSERT_TRUE(loop.waiter.WaitFor([&] { return loop.rdp.size() == 2; }));
  EXPECT_EQ(loop.rdp[1], Packet(4, 9));
  loop.platform.rdp.socket->events.data(Bytes{0x03, 0x00, 0x00, 0x13});
  ASSERT_TRUE(loop.waiter.WaitFor([&] { return loop.rdp.size() == 3; }));
  EXPECT_EQ(loop.rdp[2], Packet(3, 9, Bytes{0x03, 0x00, 0x00, 0x13}));

  // Signed out: the socket goes, the service is asked for the console, and the stream comes back
  // once the session is there.
  loop.platform.rdp.atConsole = false;
  loop.SendRdp(Packet(5, 9));
  ASSERT_TRUE(loop.waiter.WaitFor([&] { return loop.platform.rdp.socket->closed; }));
  ASSERT_TRUE(loop.waiter.WaitFor([&] { return loop.platform.rdp.carrying.size() == 2; }));
  EXPECT_EQ(loop.platform.rdp.carrying, (std::vector<bool>{true, false}));
  std::this_thread::sleep_for(600ms);
  EXPECT_EQ(loop.platform.captures.size(), 1u);
  loop.platform.rdp.atConsole = true;
  ASSERT_TRUE(loop.waiter.WaitFor([&] { return loop.platform.captures.size() == 2; }));
}

TEST(RdpSession, TellsTheViewerWhoSignsInOnceRemoteDesktopIsOffered) {
  Loopback loop;
  loop.ShowDesktop();
  ASSERT_TRUE(loop.waiter.WaitFor([&] { return loop.rdpOpen; }));
  // The sources again, now naming the account the sign-in sheet starts with.
  ASSERT_TRUE(loop.waiter.WaitFor([&] {
    for (const auto &message : loop.control)
      if (message.value("type", "") == "sources" && message.value("rdpAccount", "") == "someone@example.com") return true;
    return false;
  }));
}

TEST(RdpSession, NamesNoAccountWhereRemoteDesktopIsOff) {
  Loopback loop(false);
  loop.ShowDesktop();
  std::this_thread::sleep_for(300ms);
  std::lock_guard<std::mutex> lock(loop.waiter.mutex);
  for (const auto &message : loop.control) EXPECT_FALSE(message.contains("rdpAccount"));
}

TEST(RdpSession, TellsTheServiceTheTunnelEndedWhenTheViewerLeaves) {
  Loopback loop;
  loop.ShowDesktop();
  ASSERT_TRUE(loop.waiter.WaitFor([&] { return loop.rdpOpen; }));
  loop.SendRdp(Packet(1, 4));
  ASSERT_TRUE(loop.waiter.WaitFor([&] { return loop.platform.rdp.socket != nullptr; }));
  loop.platform.rdp.socket->events.connected();
  ASSERT_TRUE(loop.waiter.WaitFor([&] { return loop.platform.rdp.carrying.size() == 1; }));
  loop.Deliver("close", json());
  ASSERT_TRUE(loop.waiter.WaitFor([&] { return loop.platform.rdp.socket->closed && loop.platform.rdp.carrying.size() == 2; }));
  EXPECT_EQ(loop.platform.rdp.carrying.back(), false);
}

TEST(RdpSession, OffersNothingWhereRemoteDesktopIsOff) {
  Loopback loop(false);
  loop.ShowDesktop();
  std::this_thread::sleep_for(500ms);
  EXPECT_FALSE(loop.rdpOpen);
  EXPECT_TRUE(loop.platform.rdp.carrying.empty());
}

namespace {

// The first rdp-dropped the viewer got, or null.
const json *Dropped(Loopback &loop) {
  for (const auto &message : loop.control)
    if (message.value("type", "") == "rdp-dropped") return &message;
  return nullptr;
}

}  // namespace

TEST(RdpSession, DropsFilesWhereTheViewerLetGoOnceRemoteDesktopShowsTheDesktop) {
  Loopback loop;
  loop.ShowDesktop();
  ASSERT_TRUE(loop.waiter.WaitFor([&] { return loop.rdpOpen; }));
  loop.SendRdp(Packet(1, 9));
  ASSERT_TRUE(loop.waiter.WaitFor([&] { return loop.platform.rdp.socket != nullptr; }));
  loop.platform.rdp.socket->events.connected();
  ASSERT_TRUE(loop.waiter.WaitFor([&] { return loop.platform.rdp.carrying.size() == 1; }));

  // Taken although the stream's own controls wait while RDP is up, and answered under its id.
  loop.SendControl({{"type", "rdp-drop"}, {"id", 4}, {"x", 2559}, {"y", 12}, {"names", {"a.jpg", "Photos"}}});
  ASSERT_TRUE(loop.waiter.WaitFor([&] { return Dropped(loop) != nullptr; }));
  std::lock_guard<std::mutex> lock(loop.waiter.mutex);
  ASSERT_EQ(loop.platform.rdp.drops.size(), 1u);
  EXPECT_EQ(loop.platform.rdp.drops[0].x, 2559);
  EXPECT_EQ(loop.platform.rdp.drops[0].y, 12);
  EXPECT_EQ(loop.platform.rdp.drops[0].names, (std::vector<std::string>{"a.jpg", "Photos"}));
  EXPECT_EQ(*Dropped(loop), (json{{"type", "rdp-dropped"}, {"id", 4}, {"dropped", true}}));
}

namespace {

// The first drop-target the viewer got, or null.
const json *Target(Loopback &loop) {
  for (const auto &message : loop.control)
    if (message.value("type", "") == "drop-target") return &message;
  return nullptr;
}

// The desktop shown, then carried over Remote Desktop.
void ConnectRdp(Loopback &loop) {
  loop.ShowDesktop();
  ASSERT_TRUE(loop.waiter.WaitFor([&] { return loop.rdpOpen; }));
  loop.SendRdp(Packet(1, 9));
  ASSERT_TRUE(loop.waiter.WaitFor([&] { return loop.platform.rdp.socket != nullptr; }));
  loop.platform.rdp.socket->events.connected();
  ASSERT_TRUE(loop.waiter.WaitFor([&] { return loop.platform.rdp.carrying.size() == 1; }));
}

}  // namespace

TEST(RdpSession, SaysWhereDraggedFilesWouldLandInTheRemoteDesktopSession) {
  Loopback loop;
  ConnectRdp(loop);
  // Taken although the stream's own controls wait while RDP is up, and asked of that session.
  loop.SendControl({{"type", "drop-hover"}, {"x", 0.3}, {"y", 0.6}});
  ASSERT_TRUE(loop.waiter.WaitFor([&] { return Target(loop) != nullptr; }));
  std::lock_guard<std::mutex> lock(loop.waiter.mutex);
  EXPECT_EQ(loop.platform.rdp.hovers, (std::vector<std::pair<double, double>>{{0.3, 0.6}}));
  EXPECT_EQ(*Target(loop), (json{{"type", "drop-target"},
                                 {"droppable", true},
                                 {"app", "Notepad"},
                                 {"rect", {{"x", 0.25}, {"y", 0.5}, {"width", 0.5}, {"height", 0.25}}}}));
}

TEST(RdpSession, AnswersNoHoverTheRemoteDesktopSessionCannotTell) {
  Loopback loop;
  ConnectRdp(loop);
  loop.platform.rdp.hoverAnswer = std::nullopt;
  loop.SendControl({{"type", "drop-hover"}, {"x", 0.5}, {"y", 0.5}});
  ASSERT_TRUE(loop.waiter.WaitFor([&] { return loop.platform.rdp.hovers.size() == 1; }));
  std::this_thread::sleep_for(300ms);
  std::lock_guard<std::mutex> lock(loop.waiter.mutex);
  EXPECT_EQ(Target(loop), nullptr);
}

TEST(RdpSession, AsksTheStreamNotRemoteDesktopWhileTheStreamShowsTheDesktop) {
  Loopback loop;
  loop.ShowDesktop();
  ASSERT_TRUE(loop.waiter.WaitFor([&] { return loop.rdpOpen; }));
  loop.SendControl({{"type", "drop-hover"}, {"x", 0.5}, {"y", 0.5}});
  std::this_thread::sleep_for(300ms);
  std::lock_guard<std::mutex> lock(loop.waiter.mutex);
  EXPECT_TRUE(loop.platform.rdp.hovers.empty());
}

TEST(RdpSession, DropsNothingWhileRemoteDesktopIsNotUp) {
  Loopback loop;
  loop.ShowDesktop();
  // The stream shows the desktop: its own drop (FILES) is the way there, not this.
  loop.SendControl({{"type", "rdp-drop"}, {"id", 1}, {"x", 0}, {"y", 0}, {"names", {"a.jpg"}}});
  ASSERT_TRUE(loop.waiter.WaitFor([&] { return Dropped(loop) != nullptr; }));
  std::lock_guard<std::mutex> lock(loop.waiter.mutex);
  EXPECT_TRUE(loop.platform.rdp.drops.empty());
  EXPECT_EQ(Dropped(loop)->value("dropped", true), false);
  EXPECT_EQ(Dropped(loop)->value("id", 0), 1);
  EXPECT_FALSE(Dropped(loop)->value("error", "").empty());
}

TEST(RdpSession, CatchesFilesDraggedOutOfRemoteDesktopAndSaysWhenTheyAreCopied) {
  Loopback loop;
  loop.ShowDesktop();
  ASSERT_TRUE(loop.waiter.WaitFor([&] { return loop.rdpOpen; }));
  loop.SendRdp(Packet(1, 9));
  ASSERT_TRUE(loop.waiter.WaitFor([&] { return loop.platform.rdp.socket != nullptr; }));
  loop.platform.rdp.socket->events.connected();
  ASSERT_TRUE(loop.waiter.WaitFor([&] { return loop.platform.rdp.carrying.size() == 1; }));

  // Taken although the stream's own controls wait while RDP is up: files, then copied, under its id.
  loop.SendControl({{"type", "rdp-drag-out"}, {"id", 5}, {"x", 3839}, {"y", 640}});
  auto find = [&](const char *type) -> const json * {
    for (const auto &message : loop.control)
      if (message.value("type", "") == type) return &message;
    return nullptr;
  };
  ASSERT_TRUE(loop.waiter.WaitFor([&] { return find("rdp-drag-copied") != nullptr; }));
  std::lock_guard<std::mutex> lock(loop.waiter.mutex);
  ASSERT_EQ(loop.platform.rdp.dragOuts.size(), 1u);
  EXPECT_EQ(loop.platform.rdp.dragOuts[0].x, 3839);
  EXPECT_EQ(loop.platform.rdp.dragOuts[0].y, 640);
  EXPECT_EQ(loop.platform.rdp.dragOuts[0].id, 5u);
  EXPECT_EQ(*find("rdp-drag-files"),
            (json{{"type", "rdp-drag-files"},
                  {"id", 5},
                  {"files", {{{"name", "a.jpg"}, {"size", 12}, {"folder", false}}, {{"name", "Photos"}, {"size", 0}, {"folder", true}}}}}));
  EXPECT_EQ(*find("rdp-drag-copied"), (json{{"type", "rdp-drag-copied"}, {"id", 5}, {"copied", true}}));
}

TEST(RdpSession, CatchesNothingWhileRemoteDesktopIsNotUp) {
  Loopback loop;
  loop.ShowDesktop();
  loop.SendControl({{"type", "rdp-drag-out"}, {"id", 6}, {"x", 10}, {"y", 10}});
  ASSERT_TRUE(loop.waiter.WaitFor([&] {
    for (const auto &message : loop.control)
      if (message.value("type", "") == "rdp-drag-files") return true;
    return false;
  }));
  std::lock_guard<std::mutex> lock(loop.waiter.mutex);
  EXPECT_TRUE(loop.platform.rdp.dragOuts.empty());
  for (const auto &message : loop.control)
    if (message.value("type", "") == "rdp-drag-files") EXPECT_EQ(message["files"], json::array());
}

TEST(RdpSession, OffersNoRdpUdpToAViewerThatNeverSaidItTakesIt) {
  Loopback loop;
  loop.ShowDesktop(false);
  ASSERT_TRUE(loop.waiter.WaitFor([&] { return loop.rdpOpen; }));
  std::this_thread::sleep_for(500ms);
  std::lock_guard<std::mutex> lock(loop.waiter.mutex);
  EXPECT_EQ(loop.offers, 1) << "no second offer";
  EXPECT_FALSE(loop.rdpUdpOpen);
}

TEST(RdpSession, OffersRdpUdpByASecondOfferToAViewerThatTakesIt) {
  Loopback loop;
  loop.ShowDesktop(true);
  ASSERT_TRUE(loop.waiter.WaitFor([&] { return loop.rdpOpen; }));
  ASSERT_TRUE(loop.waiter.WaitFor([&] { return loop.rdpUdpOpen; })) << "the track never opened";
  EXPECT_EQ(loop.offers, 2);
}

TEST(RdpSession, RelaysRdpUdpWithRemoteDesktopWhileAnAttemptIsConnected) {
  Loopback loop;
  loop.ShowDesktop(true);
  ASSERT_TRUE(loop.waiter.WaitFor([&] { return loop.rdpOpen && loop.rdpUdpOpen; }));
  const Bytes early = {0xaa, 1};
  lsv_send_rdp_udp(loop.viewer, early.data(), early.size());
  std::this_thread::sleep_for(200ms);
  EXPECT_TRUE(loop.platform.rdp.udp.empty()) << "no UDP socket before an attempt connects";

  loop.SendRdp(Packet(1, 9));
  ASSERT_TRUE(loop.waiter.WaitFor([&] { return loop.platform.rdp.socket != nullptr; }));
  loop.platform.rdp.socket->events.connected();
  ASSERT_TRUE(loop.waiter.WaitFor([&] { return loop.platform.rdp.udp.size() == 1; }));
  auto udp = loop.platform.rdp.udp[0];
  const Bytes up = {0xff, 0xff, 0xff, 0xff, 1, 2, 3};
  ASSERT_TRUE(lsv_send_rdp_udp(loop.viewer, up.data(), up.size()));
  ASSERT_TRUE(loop.waiter.WaitFor([&] { return udp->sent.size() == 1; }));
  EXPECT_EQ(udp->sent[0], up);
  udp->events.datagram(Bytes{9, 8, 7});
  ASSERT_TRUE(loop.waiter.WaitFor([&] { return loop.rdpUdp.size() == 1; }));
  EXPECT_EQ(loop.rdpUdp[0], (Bytes{9, 8, 7}));

  // The attempt ends: the UDP socket goes with it.
  loop.SendRdp(Packet(5, 9));
  ASSERT_TRUE(loop.waiter.WaitFor([&] { return udp->closed; }));
}

namespace {
const json *FrameRateAnswer(Loopback &loop) {
  for (const auto &message : loop.control)
    if (message.value("type", "") == "rdp-frame-rate") return &message;
  return nullptr;
}
}  // namespace

TEST(RdpSession, SaysItCanSetTheRemoteSessionsFrameRateOnceRemoteDesktopIsOffered) {
  Loopback loop;
  loop.ShowDesktop();
  ASSERT_TRUE(loop.waiter.WaitFor([&] {
    for (const auto &message : loop.control)
      if (message.value("type", "") == "sources" && message.value("rdpFrameRate", false)) return true;
    return false;
  }));
}

// Before signing in: Windows reads its frame interval as each Remote Desktop connection starts.
TEST(RdpSession, SetsTheFrameRateTheViewerAsksForAndSaysSo) {
  Loopback loop;
  loop.ShowDesktop();
  ASSERT_TRUE(loop.waiter.WaitFor([&] { return loop.rdpOpen; }));
  loop.SendControl({{"type", "rdp-frame-rate"}, {"fps", 60}});
  ASSERT_TRUE(loop.waiter.WaitFor([&] { return FrameRateAnswer(loop) != nullptr; }));
  std::lock_guard<std::mutex> lock(loop.waiter.mutex);
  EXPECT_EQ(loop.platform.rdp.frameRates, std::vector<int>{60});
  EXPECT_EQ(FrameRateAnswer(loop)->value("fps", 0), 60);
  EXPECT_EQ(FrameRateAnswer(loop)->value("set", false), true);
}

TEST(RdpSession, SetsNoFrameRateWhereRemoteDesktopIsOff) {
  Loopback loop(false);
  loop.ShowDesktop();
  loop.SendControl({{"type", "rdp-frame-rate"}, {"fps", 60}});
  ASSERT_TRUE(loop.waiter.WaitFor([&] { return FrameRateAnswer(loop) != nullptr; }));
  std::lock_guard<std::mutex> lock(loop.waiter.mutex);
  EXPECT_TRUE(loop.platform.rdp.frameRates.empty());
  EXPECT_EQ(FrameRateAnswer(loop)->value("set", true), false);
  for (const auto &message : loop.control) EXPECT_FALSE(message.value("rdpFrameRate", false));
}
