#include <gtest/gtest.h>

#include <atomic>
#include <chrono>
#include <condition_variable>
#include <mutex>
#include <nlohmann/json.hpp>
#include <map>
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

struct FakeAudio : AudioCapture {
  Waiter *waiter;
  std::atomic<bool> closed{false};
  void Close() override { waiter->Change([&] { closed = true; }); }
};

struct FakePasteboard : Pasteboard {
  std::mutex mutex;
  uint64_t count = 0;
  std::optional<ClipboardContent> content;
  std::vector<ClipboardContent> written;
  uint64_t ChangeCount() override {
    std::lock_guard<std::mutex> lock(mutex);
    return count;
  }
  std::optional<ClipboardContent> Read() override {
    std::lock_guard<std::mutex> lock(mutex);
    return content;
  }
  bool Write(const ClipboardContent &next, std::string &) override {
    std::lock_guard<std::mutex> lock(mutex);
    written.push_back(next);
    content = next;
    count++;
    return true;
  }
};

// Saves dropped files in memory and drops them nowhere.
struct FakeFiles : FileHost {
  std::mutex mutex;
  std::map<std::string, std::string> saved;
  std::vector<std::pair<std::vector<std::string>, std::pair<double, double>>> placed;
  struct Partial : PartialFile {
    FakeFiles *files;
    std::string bytes;
    explicit Partial(FakeFiles *files) : files(files) {}
    bool Write(const uint8_t *data, size_t size, FileError &) override {
      bytes.append(reinterpret_cast<const char *>(data), size);
      return true;
    }
    bool Keep(const std::string &name, std::string &path, bool &taken, FileError &) override {
      std::lock_guard<std::mutex> lock(files->mutex);
      taken = files->saved.count(name) > 0;
      if (taken) return false;
      files->saved[name] = bytes;
      path = "D:\\Downloads\\" + name;
      return true;
    }
  };
  std::unique_ptr<PartialFile> CreatePartial(FileError &) override { return std::make_unique<Partial>(this); }
  DropTarget TargetAt(double, double) override { return {true, std::string("Notepad"), PictureRect{0.25, 0.5, 0.5, 0.25}}; }
  void Place(std::vector<std::string> paths, double x, double y, std::function<void(DropOutcome)> done) override {
    {
      std::lock_guard<std::mutex> lock(mutex);
      placed.push_back({paths, {x, y}});
    }
    done({true, std::string("Notepad")});
  }
  void Reveal(const std::string &) override {}
};

struct FakePlatform : DesktopPlatform {
  Waiter waiter;
  FakePasteboard pasteboard;
  FakeFiles files;
  FileHost *Files() override { return &files; }
  AudioPackets audioPackets;
  FakeAudio *audio = nullptr;
  int audioOpened = 0;
  std::unique_ptr<AudioCapture> OpenAudio(AudioPackets packets, std::string &) override {
    auto made = std::make_unique<FakeAudio>();
    made->waiter = &waiter;
    waiter.Change([&] {
      audioPackets = packets;
      audio = made.get();
      audioOpened++;
    });
    return made;
  }
  Pasteboard *Clipboard() override { return &pasteboard; }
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
  std::atomic<int> audioPackets{0};
  std::vector<json> clipboardText;
  std::vector<std::string> clipboardBytes;
  std::vector<json> filesText;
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
    callbacks.on_channel_message = [](void *user, lsp_channel channel, const uint8_t *data, size_t size, bool binary) {
      auto *self = static_cast<Loopback *>(user);
      if (channel == LSP_CHANNEL_CLIPBOARD) {
        std::string text(reinterpret_cast<const char *>(data), size);
        self->waiter.Change([&] {
          if (binary) self->clipboardBytes.push_back(text);
          else self->clipboardText.push_back(json::parse(text));
        });
        return;
      }
      if (channel == LSP_CHANNEL_FILES && !binary) {
        auto message = json::parse(std::string(reinterpret_cast<const char *>(data), size));
        self->waiter.Change([&] { self->filesText.push_back(message); });
        return;
      }
      if (channel != LSP_CHANNEL_CONTROL) return;
      auto message = json::parse(std::string(reinterpret_cast<const char *>(data), size));
      self->waiter.Change([&] { self->control.push_back(message); });
    };
    callbacks.on_rtp = [](void *user, lsv_media media, const uint8_t *, size_t) {
      auto *self = static_cast<Loopback *>(user);
      self->waiter.Change([&] { (media == LSV_MEDIA_AUDIO ? self->audioPackets : self->rtpPackets)++; });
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

  void SendClipboard(const std::string &data, bool binary) {
    lsv_send(viewer, LSP_CHANNEL_CLIPBOARD, reinterpret_cast<const uint8_t *>(data.data()), data.size(), binary);
  }

  void SendFiles(const std::string &data, bool binary) {
    lsv_send(viewer, LSP_CHANNEL_FILES, reinterpret_cast<const uint8_t *>(data.data()), data.size(), binary);
  }

  bool WaitForFiles(const std::string &t, json *found = nullptr) {
    return waiter.WaitFor([&] {
      for (const auto &message : filesText) {
        if (message.value("t", "") == t) {
          if (found) *found = message;
          return true;
        }
      }
      return false;
    });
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
  // No Retina-style density on Windows: the viewer offers no 2x choice.
  EXPECT_EQ(sources["scale"], false);
  // No single windows from Windows: the viewer offers none. Dropped files are taken.
  EXPECT_EQ(sources["windows"], false);
  EXPECT_EQ(sources["files"], true);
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

TEST(SessionManager, SyncsTheClipboardAndSendsTheSoundWhileTheDesktopIsShown) {
  Loopback loop;
  loop.Connect();
  ASSERT_TRUE(loop.WaitForControl("sources"));
  {
    std::lock_guard<std::mutex> lock(loop.platform.pasteboard.mutex);
    loop.platform.pasteboard.content = ClipboardContent{"text/plain", {'o', 'n', ' ', 'P', 'C'}};
  }
  // Nothing of the PC's clipboard before the person at it allowed the desktop.
  loop.SendClipboard(json{{"t", "get"}, {"id", 1}}.dump(), false);
  ASSERT_TRUE(loop.waiter.WaitFor([&] { return !loop.clipboardText.empty(); }));
  EXPECT_EQ(loop.clipboardText[0]["t"], "error");

  loop.SendControl({{"type", "select"}, {"source", {{"kind", "display"}}}});
  ASSERT_TRUE(loop.waiter.WaitFor([&] { return loop.pendingConsent != nullptr; }));
  loop.pendingConsent(stream::ConsentAnswer{true, std::nullopt});
  // Sound comes on with the picture, as from a Mac.
  ASSERT_TRUE(loop.WaitForControl("audio", nullptr, [](const json &m) { return m["enabled"] == true; }));
  ASSERT_TRUE(loop.platform.waiter.WaitFor([&] { return loop.platform.audio != nullptr; }));
  loop.platform.audioPackets(std::vector<uint8_t>{0xfc, 0xff, 0xfe}, 1000);
  ASSERT_TRUE(loop.waiter.WaitFor([&] { return loop.audioPackets > 0; }));

  loop.SendClipboard(json{{"t", "get"}, {"id", 2}}.dump(), false);
  ASSERT_TRUE(loop.waiter.WaitFor([&] { return !loop.clipboardBytes.empty(); }));
  EXPECT_EQ(loop.clipboardText.back()["t"], "data");
  EXPECT_EQ(loop.clipboardBytes[0], "on PC");
  loop.SendClipboard(json{{"t", "data"}, {"id", 3}, {"mime", "text/plain"}, {"size", 4}}.dump(), false);
  loop.SendClipboard("from", true);
  ASSERT_TRUE(loop.waiter.WaitFor([&] {
    return !loop.clipboardText.empty() && loop.clipboardText.back() == json{{"id", 3}, {"t", "ok"}};
  }));
  ASSERT_EQ(loop.platform.pasteboard.written.size(), 1u);
  EXPECT_EQ(loop.platform.pasteboard.written[0].bytes, (std::vector<uint8_t>{'f', 'r', 'o', 'm'}));

  // The viewer's mute switch stops the capture; switching back starts a new one.
  loop.SendControl({{"type", "audio"}, {"enabled", false}});
  ASSERT_TRUE(loop.platform.waiter.WaitFor([&] { return loop.platform.audio->closed.load(); }));
  ASSERT_TRUE(loop.WaitForControl("audio", nullptr, [](const json &m) { return m["enabled"] == false; }));
  loop.SendControl({{"type", "audio"}, {"enabled", true}});
  ASSERT_TRUE(loop.platform.waiter.WaitFor([&] { return loop.platform.audioOpened == 2; }));

  loop.Deliver("close", json());
  ASSERT_TRUE(loop.platform.waiter.WaitFor([&] { return loop.platform.audio->closed.load(); }));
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

TEST(SessionManager, TakesDroppedFilesOnceTheDesktopIsShown) {
  Loopback loop;
  loop.Connect();
  ASSERT_TRUE(loop.WaitForControl("sources"));
  // Before the person at the PC allowed the desktop nothing is droppable, and no file is taken.
  loop.SendControl({{"type", "drop-hover"}, {"x", 0.5}, {"y", 0.5}});
  json target;
  ASSERT_TRUE(loop.WaitForControl("drop-target", &target));
  EXPECT_EQ(target, (json{{"type", "drop-target"}, {"droppable", false}}));
  loop.SendFiles(json{{"t", "offer"}, {"id", 1}, {"name", "a.txt"}, {"size", 2}}.dump(), false);
  json refused;
  ASSERT_TRUE(loop.WaitForFiles("error", &refused));
  EXPECT_EQ(refused["code"], "not_allowed");

  loop.SendControl({{"type", "select"}, {"source", {{"kind", "display"}}}});
  ASSERT_TRUE(loop.waiter.WaitFor([&] { return loop.pendingConsent != nullptr; }));
  loop.pendingConsent(stream::ConsentAnswer{true, std::nullopt});
  ASSERT_TRUE(loop.platform.waiter.WaitFor([&] { return !loop.platform.opened.empty(); }));
  ASSERT_TRUE(loop.WaitForControl("consent", nullptr, [](const json &m) { return m["state"] == "granted"; }));

  loop.SendControl({{"type", "drop-hover"}, {"x", 0.4}, {"y", 0.6}});
  ASSERT_TRUE(loop.WaitForControl("drop-target", &target, [](const json &m) { return m["droppable"] == true; }));
  EXPECT_EQ(target["app"], "Notepad");
  EXPECT_EQ(target["rect"], (json{{"height", 0.25}, {"width", 0.5}, {"x", 0.25}, {"y", 0.5}}));

  loop.SendFiles(json{{"t", "offer"}, {"batch", 3}, {"id", 2}, {"name", "a.txt"}, {"size", 2}}.dump(), false);
  ASSERT_TRUE(loop.WaitForFiles("accept"));
  loop.SendFiles("hi", true);
  json done;
  ASSERT_TRUE(loop.WaitForFiles("done", &done));
  EXPECT_EQ(done, (json{{"id", 2}, {"name", "a.txt"}, {"t", "done"}}));
  loop.SendFiles(json{{"t", "place"}, {"batch", 3}, {"x", 0.4}, {"y", 0.6}}.dump(), false);
  json placed;
  ASSERT_TRUE(loop.WaitForFiles("placed", &placed));
  EXPECT_EQ(placed, (json{{"app", "Notepad"}, {"batch", 3}, {"dropped", true}, {"t", "placed"}}));
  std::lock_guard<std::mutex> lock(loop.platform.files.mutex);
  EXPECT_EQ(loop.platform.files.saved["a.txt"], "hi");
  ASSERT_EQ(loop.platform.files.placed.size(), 1u);
  EXPECT_EQ(loop.platform.files.placed[0].first, (std::vector<std::string>{"D:\\Downloads\\a.txt"}));
}
