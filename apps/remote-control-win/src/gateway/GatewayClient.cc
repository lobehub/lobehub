#include "gateway/GatewayClient.h"

#include <algorithm>

namespace lobe::gateway {

GatewayClient::GatewayClient(GatewayConfig config, Handlers handlers, WebSocketFactory sockets, GatewayTiming timing)
    : config_(std::move(config)),
      handlers_(std::move(handlers)),
      sockets_(std::move(sockets)),
      timing_(timing),
      reconnectDelay_(timing.initialReconnectDelay) {}

GatewayClient::~GatewayClient() {
  queue_.Sync([this] {
    intentional_ = true;
    Teardown();
    DropSocket();
  });
  queue_.Shutdown();
}

void GatewayClient::Connect() {
  queue_.Post([this] {
    refusedAuth_ = false;
    intentional_ = false;
    reconnectDelay_ = timing_.initialReconnectDelay;
    Open();
  });
}

void GatewayClient::Disconnect() {
  queue_.Post([this] {
    refusedAuth_ = false;
    intentional_ = true;
    Teardown();
    DropSocket();
    SetStatus(GatewayStatus::Disconnected);
  });
}

void GatewayClient::UpdateToken(std::string token) {
  queue_.Post([this, token = std::move(token)] {
    config_.token = token;
    if (!refusedAuth_) return;
    refusedAuth_ = false;
    intentional_ = false;
    reconnectDelay_ = timing_.initialReconnectDelay;
    Open();
  });
}

void GatewayClient::SendStreamSignal(StreamSignal signal) {
  // Only on an authenticated socket: the gateway takes nothing before auth.
  queue_.Post([this, signal = std::move(signal)] {
    if (status_ == GatewayStatus::Connected) Send(Encode(signal));
  });
}

void GatewayClient::Open() {
  Teardown();
  DropSocket();
  Query query{config_.connectionId, config_.deviceId, config_.hostname, config_.platform,
              config_.channel, config_.clientVersion, config_.userId, config_.workspaceId};
  auto url = WebSocketUrl(config_.gatewayUrl, query);
  if (!url) {
    SetStatus(GatewayStatus::Disconnected);
    return;
  }
  SetStatus(GatewayStatus::Connecting);
  uint64_t generation = generation_;
  WebSocket::Events events;
  events.opened = [this, generation] { queue_.Post([this, generation] { OnOpened(generation); }); };
  events.message = [this, generation](std::string text) {
    queue_.Post([this, generation, text = std::move(text)] { OnMessage(generation, text); });
  };
  events.closed = [this, generation](std::string reason) {
    queue_.Post([this, generation, reason = std::move(reason)] { OnClosed(generation, reason); });
  };
  socket_ = sockets_(*url, std::move(events));
  watchdogTimer_ = queue_.PostAfter(timing_.connectTimeout, [this, generation] {
    watchdogTimer_ = 0;
    if (generation != generation_ || status_ == GatewayStatus::Connected) return;
    ForceReconnect();
  });
}

void GatewayClient::OnOpened(uint64_t generation) {
  if (generation != generation_ || !socket_) return;
  SetStatus(GatewayStatus::Authenticating);
  Send(Encode(AuthMessage{config_.capabilities, config_.clientVersion, config_.token, config_.tokenType}));
}

void GatewayClient::OnMessage(uint64_t generation, const std::string &text) {
  if (generation != generation_ || !socket_) return;
  auto incoming = ParseIncoming(text);
  if (!incoming) return;
  if (std::holds_alternative<AuthSuccess>(*incoming)) {
    queue_.Cancel(watchdogTimer_);
    watchdogTimer_ = 0;
    reconnectDelay_ = timing_.initialReconnectDelay;
    SetStatus(GatewayStatus::Connected);
    StartHeartbeat();
  } else if (auto *failed = std::get_if<AuthFailed>(&*incoming)) {
    if (handlers_.authFailed) handlers_.authFailed(failed->reason);
    intentional_ = true;
    refusedAuth_ = true;
    Teardown();
    DropSocket();
    SetStatus(GatewayStatus::Disconnected);
  } else if (std::holds_alternative<AuthExpired>(*incoming)) {
    if (handlers_.authExpired) handlers_.authExpired();
  } else if (std::holds_alternative<HeartbeatAck>(*incoming)) {
    missedHeartbeats_ = 0;
  } else if (auto *delivery = std::get_if<StreamSignalDelivery>(&*incoming)) {
    if (handlers_.streamSignal) handlers_.streamSignal(std::move(*delivery));
  }
}

void GatewayClient::OnClosed(uint64_t generation, const std::string &reason) {
  if (generation != generation_ || !socket_) return;
  Teardown();
  DropSocket();
  if (intentional_) {
    SetStatus(GatewayStatus::Disconnected);
  } else if (reason == kReplacedReason) {
    SetStatus(GatewayStatus::Disconnected);
    if (handlers_.replaced) handlers_.replaced();
  } else {
    SetStatus(GatewayStatus::Reconnecting);
    ScheduleReconnect();
  }
}

void GatewayClient::StartHeartbeat() {
  queue_.Cancel(heartbeatTimer_);
  missedHeartbeats_ = 0;
  uint64_t generation = generation_;
  heartbeatTimer_ = queue_.PostAfter(timing_.heartbeatInterval, [this, generation] { Heartbeat(generation); });
}

void GatewayClient::Heartbeat(uint64_t generation) {
  heartbeatTimer_ = 0;
  if (generation != generation_ || status_ != GatewayStatus::Connected) return;
  missedHeartbeats_++;
  if (missedHeartbeats_ > timing_.maxMissedHeartbeats) {
    ForceReconnect();
    return;
  }
  Send(EncodeHeartbeat());
  heartbeatTimer_ = queue_.PostAfter(timing_.heartbeatInterval, [this, generation] { Heartbeat(generation); });
}

void GatewayClient::ForceReconnect() {
  Teardown();
  DropSocket();
  SetStatus(GatewayStatus::Reconnecting);
  ScheduleReconnect();
}

void GatewayClient::ScheduleReconnect() {
  queue_.Cancel(reconnectTimer_);
  auto delay = reconnectDelay_;
  reconnectDelay_ = std::min(reconnectDelay_ * 2, timing_.maxReconnectDelay);
  reconnectTimer_ = queue_.PostAfter(delay, [this] {
    reconnectTimer_ = 0;
    if (!intentional_) Open();
  });
}

void GatewayClient::Teardown() {
  for (uint64_t *timer : {&heartbeatTimer_, &watchdogTimer_, &reconnectTimer_}) {
    if (*timer) queue_.Cancel(*timer);
    *timer = 0;
  }
}

// Closes the current socket, if any; events it still sends are ignored from here on.
void GatewayClient::DropSocket() {
  generation_++;
  if (socket_) {
    socket_->Close();
    socket_.reset();
  }
}

void GatewayClient::Send(const std::string &text) {
  if (socket_) socket_->Send(text);
}

void GatewayClient::SetStatus(GatewayStatus next) {
  if (status_.exchange(next) == next) return;
  if (handlers_.status) handlers_.status(next);
}

}  // namespace lobe::gateway
