#include <gtest/gtest.h>

#include <windows.h>

#include <atomic>
#include <chrono>
#include <condition_variable>
#include <mutex>
#include <nlohmann/json.hpp>
#include <thread>
#include <vector>

#include "app/PublisherRuntime.h"

using namespace std::chrono_literals;
using nlohmann::json;
using namespace lobe;

namespace {

struct NoDisplay : stream::DesktopPlatform {
  stream::DisplayInfo MainDisplay() override { return {1920, 1080, 1920, 1080}; }
  std::unique_ptr<stream::Capture> OpenDisplay(const stream::CaptureOptions &, std::function<void(stream::EncodedFrame &&)>,
                                               std::function<void(std::string)>, std::string &error) override {
    error = "no display in this test";
    return nullptr;
  }
};

// Gateway sockets the runtime opened; the test plays the gateway.
struct Sockets {
  struct Socket : gateway::WebSocket {
    Sockets *owner;
    std::string url;
    Events events;
    void Send(const std::string &text) override {
      std::lock_guard<std::mutex> lock(owner->mutex);
      owner->sent.push_back(text);
      owner->changed.notify_all();
    }
    void Close() override {}
  };
  std::mutex mutex;
  std::condition_variable changed;
  std::vector<std::string> urls;
  std::vector<std::string> sent;
  Socket *last = nullptr;
  gateway::WebSocketFactory Factory() {
    return [this](const std::string &url, gateway::WebSocket::Events events) {
      auto socket = std::make_unique<Socket>();
      socket->owner = this;
      socket->url = url;
      socket->events = std::move(events);
      std::lock_guard<std::mutex> lock(mutex);
      urls.push_back(url);
      last = socket.get();
      changed.notify_all();
      return std::unique_ptr<gateway::WebSocket>(std::move(socket));
    };
  }
  template <typename P> bool WaitFor(P predicate) {
    std::unique_lock<std::mutex> lock(mutex);
    return changed.wait_for(lock, 5s, predicate);
  }
};

// LobeHub's end of the pipe. Overlapped, as Node's pipes are: a handle opened for synchronous I/O
// runs one call at a time, so a write would wait behind the reader's pending read.
struct App {
  HANDLE pipe = INVALID_HANDLE_VALUE;
  HANDLE readEvent = CreateEventW(nullptr, TRUE, FALSE, nullptr);
  HANDLE writeEvent = CreateEventW(nullptr, TRUE, FALSE, nullptr);
  std::mutex mutex;
  std::condition_variable changed;
  std::vector<json> received;
  std::atomic<bool> done{false};
  std::thread reader;

  explicit App(const std::wstring &name) {
    WaitNamedPipeW(name.c_str(), 2000);
    pipe = CreateFileW(name.c_str(), GENERIC_READ | GENERIC_WRITE, 0, nullptr, OPEN_EXISTING, FILE_FLAG_OVERLAPPED, nullptr);
    reader = std::thread([this] {
      std::string pending;
      char buffer[4096];
      while (!done) {
        OVERLAPPED overlapped{};
        overlapped.hEvent = readEvent;
        ResetEvent(readEvent);
        DWORD read = 0;
        if (!ReadFile(pipe, buffer, sizeof(buffer), &read, &overlapped)) {
          if (GetLastError() != ERROR_IO_PENDING || !GetOverlappedResult(pipe, &overlapped, &read, TRUE)) return;
        }
        if (!read) return;
        pending.append(buffer, read);
        for (size_t newline; (newline = pending.find('\n')) != std::string::npos;) {
          auto message = json::parse(pending.substr(0, newline));
          pending.erase(0, newline + 1);
          std::lock_guard<std::mutex> lock(mutex);
          received.push_back(message);
          changed.notify_all();
        }
      }
    });
  }
  ~App() {
    done = true;
    CancelIoEx(pipe, nullptr);
    reader.join();
    CloseHandle(pipe);
    CloseHandle(readEvent);
    CloseHandle(writeEvent);
  }
  void Send(const json &message) {
    std::string line = message.dump() + "\n";
    OVERLAPPED overlapped{};
    overlapped.hEvent = writeEvent;
    ResetEvent(writeEvent);
    DWORD written = 0;
    if (!WriteFile(pipe, line.data(), static_cast<DWORD>(line.size()), &written, &overlapped) && GetLastError() == ERROR_IO_PENDING)
      GetOverlappedResult(pipe, &overlapped, &written, TRUE);
  }
  bool WaitFor(const std::string &type, json *found = nullptr, std::chrono::milliseconds limit = 5s) {
    std::unique_lock<std::mutex> lock(mutex);
    return changed.wait_for(lock, limit, [&] {
      for (const auto &message : received)
        if (message["type"] == type) {
          if (found) *found = message;
          return true;
        }
      return false;
    });
  }
  size_t Count() {
    std::lock_guard<std::mutex> lock(mutex);
    return received.size();
  }
};

std::wstring UniquePipe() {
  static std::atomic<int> next{0};
  return L"\\\\.\\pipe\\lobehub-rc-runtime-" + std::to_wstring(GetCurrentProcessId()) + L"-" + std::to_wstring(next++);
}

const crypto::Bytes kSecret(32, 0x5a);
const std::string kNonce = std::string(64, 'c');

struct Fixture {
  NoDisplay display;
  Sockets sockets;
  std::wstring pipe = UniquePipe();
  std::unique_ptr<app::PublisherRuntime> runtime;

  explicit Fixture(std::chrono::milliseconds grace = 30s) {
    app::PublisherRuntime::Options options;
    options.pipeName = pipe;
    options.pinned = {helper::CurrentUserSid(), "user-1", "https://app.lobehub.com", kSecret, "wss://gw.example"};
    options.version = "2.3.14";
    options.connectionId = "conn-pc";
    options.hostname = "innei-pc";
    options.platform = &display;
    options.sockets = sockets.Factory();
    options.appGrace = grace;
    runtime = std::make_unique<app::PublisherRuntime>(options);
    std::string error;
    EXPECT_TRUE(runtime->Start(error)) << error;
  }

  void Verify(App &app) {
    app.Send({{"type", "challenge"}, {"nonce", kNonce}});
    json response;
    ASSERT_TRUE(app.WaitFor("challenge-response", &response));
    app.Send({{"type", "challenge-proof"}, {"mac", app::AppProof(kSecret, response["nonce"].get<std::string>())}});
    app.Send({{"type", "hello"}, {"appVersion", "2.3.14"}, {"protocol", 1}});
    ASSERT_TRUE(app.WaitFor("welcome"));
  }
};

json Gateway(const std::string &userId, const std::string &server, const std::string &gateway = "https://gw.example") {
  return {{"type", "gateway"},
          {"config", {{"deviceId", "innei-pc"}, {"gatewayUrl", gateway}, {"serverUrl", server}, {"token", "jwt"}, {"userId", userId}}}};
}

}  // namespace

TEST(PublisherRuntime, TakesNothingBeforeTheAppProvesItHoldsTheSecret) {
  Fixture fixture;
  App app(fixture.pipe);
  app.Send({{"type", "hello"}, {"appVersion", "2.3.14"}, {"protocol", 1}});
  app.Send(Gateway("user-1", "https://app.lobehub.com"));
  std::this_thread::sleep_for(300ms);
  EXPECT_EQ(app.Count(), 0u);
  EXPECT_TRUE(fixture.sockets.urls.empty());

  app.Send({{"type", "challenge"}, {"nonce", kNonce}});
  json response;
  ASSERT_TRUE(app.WaitFor("challenge-response", &response));
  EXPECT_EQ(response["mac"], crypto::Hex(crypto::HmacSha256(kSecret, kNonce)));
  std::string nonce = response["nonce"];
  EXPECT_EQ(nonce.size(), 64u);
  // Answering the app is not enough: the app has to prove the secret too.
  app.Send({{"type", "hello"}, {"appVersion", "2.3.14"}, {"protocol", 1}});
  std::this_thread::sleep_for(300ms);
  EXPECT_FALSE(app.WaitFor("welcome", nullptr, 0ms));
  app.Send({{"type", "challenge-proof"}, {"mac", app::AppProof(kSecret, nonce)}});
  app.Send({{"type", "hello"}, {"appVersion", "2.3.14"}, {"protocol", 1}});
  json welcome;
  ASSERT_TRUE(app.WaitFor("welcome", &welcome));
  EXPECT_EQ(welcome["protocol"], 1);
  EXPECT_EQ(welcome["helperVersion"], "2.3.14");
  json status;
  ASSERT_TRUE(app.WaitFor("gateway-status", &status));
  EXPECT_EQ(status["ready"], false);
  ASSERT_TRUE(app.WaitFor("publishing"));
}

TEST(PublisherRuntime, IgnoresAClientThatCannotProveTheSecret) {
  Fixture fixture;
  App app(fixture.pipe);
  app.Send({{"type", "challenge"}, {"nonce", kNonce}});
  json response;
  ASSERT_TRUE(app.WaitFor("challenge-response", &response));
  std::string nonce = response["nonce"];
  // A program of this user without the secret: a guessed proof, then a second challenge to get the
  // publisher to compute something useful, then the right proof too late.
  app.Send({{"type", "challenge-proof"}, {"mac", std::string(64, '0')}});
  app.Send({{"type", "challenge"}, {"nonce", std::string(64, 'd')}});
  app.Send({{"type", "challenge-proof"}, {"mac", app::AppProof(kSecret, nonce)}});
  app.Send({{"type", "hello"}, {"appVersion", "2.3.14"}, {"protocol", 1}});
  app.Send(Gateway("user-1", "https://app.lobehub.com"));
  std::this_thread::sleep_for(300ms);
  EXPECT_EQ(app.Count(), 1u);
  EXPECT_FALSE(app.WaitFor("welcome", nullptr, 0ms));
  EXPECT_TRUE(fixture.sockets.urls.empty());
}

TEST(PublisherRuntime, SignsInOnlyThePinnedAccountAndServer) {
  Fixture fixture;
  App app(fixture.pipe);
  fixture.Verify(app);
  app.Send(Gateway("someone-else", "https://app.lobehub.com"));
  app.Send(Gateway("user-1", "https://evil.example"));
  // A gateway the install did not see: it would take the stream opens and grant itself consent.
  app.Send(Gateway("user-1", "https://app.lobehub.com", "ws://127.0.0.1:9999"));
  std::this_thread::sleep_for(300ms);
  EXPECT_TRUE(fixture.sockets.urls.empty());

  app.Send(Gateway("user-1", "https://APP.lobehub.com:443/some/path"));
  ASSERT_TRUE(fixture.sockets.WaitFor([&] { return !fixture.sockets.urls.empty(); }));
  EXPECT_EQ(fixture.sockets.urls[0],
            "wss://gw.example/ws?connectionId=conn-pc&deviceId=innei-pc&hostname=innei-pc&platform=win32&channel=stream-host"
            "&clientVersion=2.3.14&userId=user-1");
  fixture.sockets.last->events.opened();
  ASSERT_TRUE(fixture.sockets.WaitFor([&] { return !fixture.sockets.sent.empty(); }));
  EXPECT_EQ(json::parse(fixture.sockets.sent[0])["capabilities"]["streaming"]["desktop"], true);
  EXPECT_EQ(json::parse(fixture.sockets.sent[0])["capabilities"]["streaming"]["guests"], true);
  fixture.sockets.last->events.message(R"({"type":"auth_success"})");
  ASSERT_TRUE(app.WaitFor("gateway-status", nullptr) && [&] {
    std::unique_lock<std::mutex> lock(app.mutex);
    return app.changed.wait_for(lock, 5s, [&] {
      for (const auto &m : app.received)
        if (m["type"] == "gateway-status" && m["ready"] == true) return true;
      return false;
    });
  }());
}

TEST(PublisherRuntime, AsksTheAppAndOnlyKnownViewersGetInWithoutIt) {
  Fixture fixture(200ms);
  std::mutex mutex;
  std::condition_variable changed;
  std::vector<stream::ConsentAnswer> answers;
  auto collect = [&](stream::ConsentAnswer answer) {
    std::lock_guard<std::mutex> lock(mutex);
    answers.push_back(answer);
    changed.notify_all();
  };
  auto waitAnswers = [&](size_t count) {
    std::unique_lock<std::mutex> lock(mutex);
    return changed.wait_for(lock, 5s, [&] { return answers.size() >= count; });
  };
  {
    App app(fixture.pipe);
    fixture.Verify(app);
    app.Send({{"type", "viewers"}, {"viewers", {{"mac", {{"grantedAt", 1}, {"hash", crypto::Hex(crypto::Sha256("known"))}, {"name", "Mac"}}}}}});
    fixture.runtime->RequestConsent("mac", "Mac", std::string("known"), collect);
    json request;
    ASSERT_TRUE(app.WaitFor("consent-request", &request));
    EXPECT_EQ(request["viewerName"], "Mac");
    EXPECT_EQ(request["credential"], "known");
    app.Send({{"type", "consent-result"}, {"requestId", request["requestId"]}, {"granted", true}, {"credential", "issued"}});
    ASSERT_TRUE(waitAnswers(1));
    EXPECT_TRUE(answers[0].granted);
    EXPECT_EQ(answers[0].credential, "issued");
  }
  // LobeHub closed: a viewer with a credential it issued gets in, anyone else does not.
  std::this_thread::sleep_for(100ms);
  fixture.runtime->RequestConsent("mac", "Mac", std::string("known"), collect);
  fixture.runtime->RequestConsent("mac", "Mac", std::string("guess"), collect);
  fixture.runtime->RequestConsent("air", "Air", std::nullopt, collect);
  ASSERT_TRUE(waitAnswers(4));
  EXPECT_TRUE(answers[1].granted);
  EXPECT_FALSE(answers[2].granted);
  EXPECT_FALSE(answers[3].granted);
}

TEST(PublisherRuntime, MakesWayForANewerPublisherOnceNobodyWatches) {
  Fixture fixture;
  std::atomic<int> retired{0};
  fixture.runtime->RetireWhenIdle([&] { retired++; });
  for (int i = 0; i < 50 && !retired; i++) std::this_thread::sleep_for(10ms);
  EXPECT_EQ(retired, 1);
  // Later changes do not run it again.
  fixture.runtime->EndAll();
  std::this_thread::sleep_for(100ms);
  EXPECT_EQ(retired, 1);
}

TEST(PublisherRuntime, OriginComparesSchemeHostAndPort) {
  EXPECT_EQ(app::OriginOf("https://App.LobeHub.com/x?y"), "https://app.lobehub.com");
  EXPECT_EQ(app::OriginOf("https://app.lobehub.com:443"), "https://app.lobehub.com");
  EXPECT_EQ(app::OriginOf("http://10.0.0.85:3070/"), "http://10.0.0.85:3070");
  EXPECT_EQ(app::OriginOf("http://user@evil.example"), "");
  EXPECT_EQ(app::OriginOf("file:///c:/x"), "");
}
