#include <gtest/gtest.h>

#include <chrono>
#include <condition_variable>
#include <mutex>
#include <nlohmann/json.hpp>
#include <string>
#include <thread>
#include <vector>

#include "gateway/GatewayClient.h"

using namespace std::chrono_literals;
using nlohmann::json;
using namespace lobe::gateway;

namespace {

// Sockets the client opened, newest last; the test plays the gateway on them. The network keeps
// each one after the client lets go of it, so the test can still look at it and send on it.
struct FakeNetwork {
  struct Socket {
    FakeNetwork *network;
    std::string url;
    WebSocket::Events events;
    std::vector<std::string> sent;
    bool closed = false;
  };
  // What the client holds.
  struct Handle : WebSocket {
    std::shared_ptr<Socket> socket;
    void Send(const std::string &text) override {
      std::lock_guard<std::mutex> lock(socket->network->mutex);
      socket->sent.push_back(text);
      socket->network->changed.notify_all();
    }
    void Close() override {
      std::lock_guard<std::mutex> lock(socket->network->mutex);
      socket->closed = true;
    }
  };

  std::mutex mutex;
  std::condition_variable changed;
  std::vector<Socket *> sockets;
  std::vector<std::shared_ptr<Socket>> kept;

  WebSocketFactory Factory() {
    return [this](const std::string &url, WebSocket::Events events) {
      auto socket = std::make_shared<Socket>();
      socket->network = this;
      socket->url = url;
      socket->events = std::move(events);
      auto handle = std::make_unique<Handle>();
      handle->socket = socket;
      std::lock_guard<std::mutex> lock(mutex);
      sockets.push_back(socket.get());
      kept.push_back(socket);
      changed.notify_all();
      return std::unique_ptr<WebSocket>(std::move(handle));
    };
  }
  template <typename P> bool WaitFor(P predicate, std::chrono::milliseconds limit = 2s) {
    std::unique_lock<std::mutex> lock(mutex);
    return changed.wait_for(lock, limit, predicate);
  }
  size_t Count() {
    std::lock_guard<std::mutex> lock(mutex);
    return sockets.size();
  }
  Socket *Last() {
    std::lock_guard<std::mutex> lock(mutex);
    return sockets.back();
  }
  std::vector<std::string> Sent(Socket *socket) {
    std::lock_guard<std::mutex> lock(mutex);
    return socket->sent;
  }
};

struct Recorder {
  std::mutex mutex;
  std::condition_variable changed;
  std::vector<GatewayStatus> statuses;
  std::vector<StreamSignalDelivery> signals;
  std::vector<std::string> authFailures;
  int replaced = 0;
  int expired = 0;

  GatewayClient::Handlers Handlers() {
    GatewayClient::Handlers handlers;
    handlers.status = [this](GatewayStatus status) { Bump([&] { statuses.push_back(status); }); };
    handlers.streamSignal = [this](StreamSignalDelivery delivery) { Bump([&] { signals.push_back(std::move(delivery)); }); };
    handlers.replaced = [this] { Bump([&] { replaced++; }); };
    handlers.authFailed = [this](std::string reason) { Bump([&] { authFailures.push_back(std::move(reason)); }); };
    handlers.authExpired = [this] { Bump([&] { expired++; }); };
    return handlers;
  }
  template <typename F> void Bump(F f) {
    std::lock_guard<std::mutex> lock(mutex);
    f();
    changed.notify_all();
  }
  template <typename P> bool WaitFor(P predicate, std::chrono::milliseconds limit = 2s) {
    std::unique_lock<std::mutex> lock(mutex);
    return changed.wait_for(lock, limit, predicate);
  }
  bool Saw(GatewayStatus status) {
    std::lock_guard<std::mutex> lock(mutex);
    return !statuses.empty() && statuses.back() == status;
  }
};

GatewayConfig Config() {
  GatewayConfig config;
  config.gatewayUrl = "https://gw.example";
  config.token = "t1";
  config.deviceId = "innei-pc";
  config.connectionId = "conn-1";
  config.userId = "u1";
  config.hostname = "innei-pc";
  config.clientVersion = "2.3.13";
  config.capabilities = Capabilities{true, false};
  return config;
}

GatewayTiming Fast() {
  GatewayTiming timing;
  timing.heartbeatInterval = 40ms;
  timing.maxMissedHeartbeats = 2;
  timing.connectTimeout = 300ms;
  timing.initialReconnectDelay = 10ms;
  timing.maxReconnectDelay = 40ms;
  return timing;
}

// Opens the newest socket and answers its auth.
void Authenticate(FakeNetwork &network, Recorder &recorder) {
  auto *socket = network.Last();
  socket->events.opened();
  ASSERT_TRUE(network.WaitFor([&] { return !socket->sent.empty(); }));
  socket->events.message(R"({"type":"auth_success"})");
  ASSERT_TRUE(recorder.WaitFor([&] { return !recorder.statuses.empty() && recorder.statuses.back() == GatewayStatus::Connected; }));
}

}  // namespace

TEST(GatewayClient, AuthenticatesFirstOnTheStreamHostChannel) {
  FakeNetwork network;
  Recorder recorder;
  GatewayClient client(Config(), recorder.Handlers(), network.Factory(), Fast());
  client.Connect();
  ASSERT_TRUE(network.WaitFor([&] { return network.sockets.size() == 1; }));
  EXPECT_EQ(network.Last()->url,
            "wss://gw.example/ws?connectionId=conn-1&deviceId=innei-pc&hostname=innei-pc&platform=win32"
            "&channel=stream-host&clientVersion=2.3.13&userId=u1");
  Authenticate(network, recorder);
  auto sent = network.Sent(network.Last());
  EXPECT_EQ(json::parse(sent[0]), json::parse(R"({"type":"auth","token":"t1","tokenType":"jwt","clientVersion":"2.3.13",
      "capabilities":{"streaming":{"desktop":true,"simulator":false}}})"));
  EXPECT_EQ(client.status(), GatewayStatus::Connected);
}

TEST(GatewayClient, HeartbeatsAndReconnectsAfterMissedAcks) {
  FakeNetwork network;
  Recorder recorder;
  GatewayClient client(Config(), recorder.Handlers(), network.Factory(), Fast());
  client.Connect();
  ASSERT_TRUE(network.WaitFor([&] { return network.sockets.size() == 1; }));
  Authenticate(network, recorder);
  auto *first = network.Last();
  ASSERT_TRUE(network.WaitFor([&] { return first->sent.size() >= 2; }));
  EXPECT_EQ(json::parse(network.Sent(first)[1]), json::parse(R"({"type":"heartbeat"})"));
  // No acks: past the missed limit the client gives up on this socket and opens another.
  ASSERT_TRUE(network.WaitFor([&] { return network.sockets.size() == 2; }));
  EXPECT_TRUE(first->closed);
}

TEST(GatewayClient, KeepsASocketWhoseHeartbeatsAreAcknowledged) {
  FakeNetwork network;
  Recorder recorder;
  GatewayClient client(Config(), recorder.Handlers(), network.Factory(), Fast());
  client.Connect();
  ASSERT_TRUE(network.WaitFor([&] { return network.sockets.size() == 1; }));
  Authenticate(network, recorder);
  auto *socket = network.Last();
  for (int i = 0; i < 6; i++) {
    std::this_thread::sleep_for(40ms);
    socket->events.message(R"({"type":"heartbeat_ack"})");
  }
  EXPECT_EQ(network.Count(), 1u);
}

TEST(GatewayClient, ReconnectsWhenTheSocketCloses) {
  FakeNetwork network;
  Recorder recorder;
  GatewayClient client(Config(), recorder.Handlers(), network.Factory(), Fast());
  client.Connect();
  ASSERT_TRUE(network.WaitFor([&] { return network.sockets.size() == 1; }));
  Authenticate(network, recorder);
  network.Last()->events.closed("going away");
  ASSERT_TRUE(network.WaitFor([&] { return network.sockets.size() == 2; }));
  Authenticate(network, recorder);
}

TEST(GatewayClient, StaysDownWhenAnotherConnectionReplacesIt) {
  FakeNetwork network;
  Recorder recorder;
  GatewayClient client(Config(), recorder.Handlers(), network.Factory(), Fast());
  client.Connect();
  ASSERT_TRUE(network.WaitFor([&] { return network.sockets.size() == 1; }));
  Authenticate(network, recorder);
  network.Last()->events.closed("Replaced by new connection");
  ASSERT_TRUE(recorder.WaitFor([&] { return recorder.replaced == 1; }));
  std::this_thread::sleep_for(150ms);
  EXPECT_EQ(network.Count(), 1u);
  EXPECT_EQ(client.status(), GatewayStatus::Disconnected);
}

TEST(GatewayClient, WaitsForANewTokenAfterTheGatewayRefusesOne) {
  FakeNetwork network;
  Recorder recorder;
  GatewayClient client(Config(), recorder.Handlers(), network.Factory(), Fast());
  client.Connect();
  ASSERT_TRUE(network.WaitFor([&] { return network.sockets.size() == 1; }));
  auto *socket = network.Last();
  socket->events.opened();
  socket->events.message(R"({"type":"auth_failed","reason":"expired"})");
  ASSERT_TRUE(recorder.WaitFor([&] { return recorder.authFailures.size() == 1; }));
  EXPECT_EQ(recorder.authFailures[0], "expired");
  std::this_thread::sleep_for(150ms);
  EXPECT_EQ(network.Count(), 1u);
  EXPECT_EQ(client.status(), GatewayStatus::Disconnected);
  client.UpdateToken("t2");
  ASSERT_TRUE(network.WaitFor([&] { return network.sockets.size() == 2; }));
  network.Last()->events.opened();
  ASSERT_TRUE(network.WaitFor([&] { return !network.sockets.back()->sent.empty(); }));
  EXPECT_EQ(json::parse(network.Sent(network.Last())[0])["token"], "t2");
}

TEST(GatewayClient, GivesUpOnASocketThatNeverAuthenticates) {
  FakeNetwork network;
  Recorder recorder;
  GatewayClient client(Config(), recorder.Handlers(), network.Factory(), Fast());
  client.Connect();
  ASSERT_TRUE(network.WaitFor([&] { return network.sockets.size() == 1; }));
  network.Last()->events.opened();
  ASSERT_TRUE(network.WaitFor([&] { return network.sockets.size() == 2; }, 2s));
}

TEST(GatewayClient, DeliversStreamSignalsAndIgnoresAnAbandonedSocket) {
  FakeNetwork network;
  Recorder recorder;
  GatewayClient client(Config(), recorder.Handlers(), network.Factory(), Fast());
  client.Connect();
  ASSERT_TRUE(network.WaitFor([&] { return network.sockets.size() == 1; }));
  Authenticate(network, recorder);
  auto *first = network.Last();
  first->events.message(R"({"type":"stream_signal","fromDeviceId":"mac","kind":"open","sessionId":"s1"})");
  ASSERT_TRUE(recorder.WaitFor([&] { return recorder.signals.size() == 1; }));
  EXPECT_EQ(recorder.signals[0].kind, "open");
  first->events.closed("network");
  ASSERT_TRUE(network.WaitFor([&] { return network.sockets.size() == 2; }));
  first->events.message(R"({"type":"stream_signal","fromDeviceId":"mac","kind":"late","sessionId":"s1"})");
  std::this_thread::sleep_for(50ms);
  EXPECT_EQ(recorder.signals.size(), 1u);
  // Not authenticated on the new socket yet: nothing but auth may go first, so the signal is dropped.
  client.SendStreamSignal(StreamSignal{"answer", json{{"sdp", "v=0"}}, "s1", "mac"});
  Authenticate(network, recorder);
  client.SendStreamSignal(StreamSignal{"candidate", json{{"candidate", "c"}}, "s1", "mac"});
  ASSERT_TRUE(network.WaitFor([&] { return network.sockets.back()->sent.size() >= 2; }));
  auto sent = network.Sent(network.Last());
  ASSERT_EQ(sent.size(), 2u);
  EXPECT_EQ(json::parse(sent[0])["type"], "auth");
  EXPECT_EQ(json::parse(sent[1])["kind"], "candidate");
}

TEST(GatewayClient, DisconnectStopsReconnecting) {
  FakeNetwork network;
  Recorder recorder;
  GatewayClient client(Config(), recorder.Handlers(), network.Factory(), Fast());
  client.Connect();
  ASSERT_TRUE(network.WaitFor([&] { return network.sockets.size() == 1; }));
  Authenticate(network, recorder);
  client.Disconnect();
  ASSERT_TRUE(recorder.WaitFor([&] { return !recorder.statuses.empty() && recorder.statuses.back() == GatewayStatus::Disconnected; }));
  EXPECT_TRUE(network.Last()->closed);
  std::this_thread::sleep_for(150ms);
  EXPECT_EQ(network.Count(), 1u);
}

TEST(GatewayProxy, TakesHttpProxiesWithTheirCredentials) {
  using lobe::gateway::NamedProxy;
  using lobe::gateway::ParseProxy;
  EXPECT_EQ(ParseProxy("http://127.0.0.1:7890"), (NamedProxy{"127.0.0.1:7890", "", ""}));
  EXPECT_EQ(ParseProxy("HTTPS://proxy.corp:8443/"), (NamedProxy{"proxy.corp:8443", "", ""}));
  EXPECT_EQ(ParseProxy("http://me:p%40ss@proxy:3128"), (NamedProxy{"proxy:3128", "me", "p@ss"}));
  // WinHTTP has no SOCKS: the publisher goes without, as the trace says.
  EXPECT_FALSE(ParseProxy("socks5://127.0.0.1:1080"));
  EXPECT_FALSE(ParseProxy(""));
  EXPECT_FALSE(ParseProxy("http://:8080"));
}
