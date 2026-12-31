#include <gtest/gtest.h>

#include <chrono>
#include <condition_variable>
#include <cstdlib>
#include <mutex>
#include <string>

#include "gateway/GatewayClient.h"

using namespace std::chrono_literals;
using namespace lobe::gateway;

namespace {

std::string Env(const char *name) {
  char *value = nullptr;
  size_t size = 0;
  if (_dupenv_s(&value, &size, name) || !value) return {};
  std::string out(value);
  free(value);
  return out;
}

}  // namespace

// Against a real Device Gateway over WinHTTP, when LOBEHUB_TEST_GATEWAY (its http(s) URL),
// LOBEHUB_TEST_GATEWAY_TOKEN, LOBEHUB_TEST_GATEWAY_DEVICE and LOBEHUB_TEST_GATEWAY_USER are set.
TEST(GatewayLive, AuthenticatesOverWinHttp) {
  GatewayConfig config;
  config.gatewayUrl = Env("LOBEHUB_TEST_GATEWAY");
  config.token = Env("LOBEHUB_TEST_GATEWAY_TOKEN");
  config.deviceId = Env("LOBEHUB_TEST_GATEWAY_DEVICE");
  config.userId = Env("LOBEHUB_TEST_GATEWAY_USER");
  if (config.gatewayUrl.empty() || config.token.empty() || config.deviceId.empty()) GTEST_SKIP() << "no test gateway";
  config.connectionId = "remote-control-live-test";
  config.hostname = "remote-control-live-test";
  std::mutex mutex;
  std::condition_variable changed;
  GatewayStatus last = GatewayStatus::Disconnected;
  std::string failure;
  GatewayClient::Handlers handlers;
  handlers.status = [&](GatewayStatus status) {
    std::lock_guard<std::mutex> lock(mutex);
    last = status;
    changed.notify_all();
  };
  handlers.authFailed = [&](std::string reason) {
    std::lock_guard<std::mutex> lock(mutex);
    failure = reason;
    changed.notify_all();
  };
  GatewayClient client(config, handlers);
  client.Connect();
  std::unique_lock<std::mutex> lock(mutex);
  ASSERT_TRUE(changed.wait_for(lock, 20s, [&] { return last == GatewayStatus::Connected || !failure.empty(); }));
  EXPECT_EQ(failure, "");
  EXPECT_EQ(last, GatewayStatus::Connected);
  lock.unlock();
  client.Disconnect();
}
