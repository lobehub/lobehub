#pragma once

#include <atomic>
#include <chrono>
#include <cstdint>
#include <functional>
#include <memory>
#include <optional>
#include <string>

#include "common/SerialQueue.h"
#include "gateway/GatewayMessages.h"
#include "gateway/WebSocket.h"

namespace lobe::gateway {

struct GatewayConfig {
  std::string gatewayUrl;
  std::string token;
  std::optional<std::string> tokenType = "jwt";
  std::string deviceId;
  std::string connectionId;
  std::optional<std::string> channel = "stream-host";
  std::optional<std::string> userId;
  std::optional<std::string> workspaceId;
  std::string platform = "win32";
  std::string hostname;
  std::optional<std::string> clientVersion;
  std::optional<Capabilities> capabilities;
};

// The TypeScript client's values.
struct GatewayTiming {
  std::chrono::milliseconds heartbeatInterval{30000};
  int maxMissedHeartbeats = 3;
  std::chrono::milliseconds connectTimeout{15000};
  std::chrono::milliseconds initialReconnectDelay{1000};
  std::chrono::milliseconds maxReconnectDelay{30000};
};

enum class GatewayStatus { Disconnected, Connecting, Authenticating, Connected, Reconnecting };

// The publisher's own Device Gateway connection (channel stream-host), as the Mac native publisher
// has it (apps/stream-mac StreamGateway/GatewayClient.swift): auth as the first message, heartbeats
// with a forced reconnect after missed acks, a deadline for getting authenticated, exponential
// backoff, and staying down when another client takes over the same connection id. Handlers run
// on the client's own queue.
class GatewayClient {
 public:
  struct Handlers {
    std::function<void(GatewayStatus)> status;
    std::function<void(StreamSignalDelivery)> streamSignal;
    // Another process holding this connection id took over; reconnecting would knock it off in turn.
    std::function<void()> replaced;
    std::function<void(std::string)> authFailed;
    // The token ran out while connected: hand a fresh one to UpdateToken.
    std::function<void()> authExpired;
  };

  // Close reason the gateway sends when a newer socket with the same connection id takes over.
  static constexpr const char *kReplacedReason = "Replaced by new connection";

  GatewayClient(GatewayConfig config, Handlers handlers, WebSocketFactory sockets = WinHttpWebSockets(L"LobeHub-Remote-Control"),
                GatewayTiming timing = {});
  ~GatewayClient();

  void Connect();
  void Disconnect();
  // Used from the next auth on. A connection the gateway turned away comes back with it; one the
  // caller closed does not.
  void UpdateToken(std::string token);
  // Dropped unless connected and authenticated.
  void SendStreamSignal(StreamSignal signal);
  GatewayStatus status() const { return status_.load(); }

 private:
  // All on queue_.
  void Open();
  void OnOpened(uint64_t generation);
  void OnMessage(uint64_t generation, const std::string &text);
  void OnClosed(uint64_t generation, const std::string &reason);
  void StartHeartbeat();
  void Heartbeat(uint64_t generation);
  void ForceReconnect();
  void ScheduleReconnect();
  void Teardown();
  void DropSocket();
  void Send(const std::string &text);
  void SetStatus(GatewayStatus next);

  GatewayConfig config_;
  Handlers handlers_;
  WebSocketFactory sockets_;
  GatewayTiming timing_;
  std::unique_ptr<WebSocket> socket_;
  // Bumped for every socket, so events of an abandoned one are ignored.
  uint64_t generation_ = 0;
  bool intentional_ = false;
  // Down because the gateway refused the token: a refreshed one reconnects.
  bool refusedAuth_ = false;
  std::chrono::milliseconds reconnectDelay_;
  int missedHeartbeats_ = 0;
  uint64_t heartbeatTimer_ = 0;
  uint64_t watchdogTimer_ = 0;
  uint64_t reconnectTimer_ = 0;
  std::atomic<GatewayStatus> status_{GatewayStatus::Disconnected};
  // Last, so it stops before the rest is destroyed.
  SerialQueue queue_;
};

}  // namespace lobe::gateway
