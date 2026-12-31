#pragma once

// Device Gateway messages for the stream-host connection: the subset the Mac native publisher
// speaks (apps/stream-mac Sources/StreamGateway/GatewayMessages.swift), from the TypeScript
// packages/device-gateway-client.

#include <cstdint>
#include <nlohmann/json.hpp>
#include <optional>
#include <string>
#include <string_view>
#include <variant>
#include <vector>

namespace lobe::gateway {

// The routing the gateway reads from the WebSocket URL (the token goes in the first message).
struct Query {
  std::string connectionId;
  std::string deviceId;
  std::optional<std::string> hostname;
  std::optional<std::string> platform;
  std::optional<std::string> channel;
  std::optional<std::string> clientVersion;
  std::optional<std::string> userId;
  std::optional<std::string> workspaceId;
};

// ws(s)://<host><prefix>/ws?… for an http(s) gateway base, like the TypeScript client's
// toDeviceGatewayWebSocketUrl; nothing for any other base.
std::optional<std::string> WebSocketUrl(std::string_view base, const Query &query);

// What this device can publish (DeviceCapabilities).
struct Capabilities {
  bool desktop = false;
  bool simulator = false;
  // Keeps a guest to what its grant allows and ends it on time; the gateway sends guests nowhere else.
  bool guests = false;
};

struct AuthMessage {
  std::optional<Capabilities> capabilities;
  std::optional<std::string> clientVersion;
  std::string token;
  std::optional<std::string> tokenType;
};

// Device → gateway, inside an open session. A null payload is left out.
struct StreamSignal {
  std::string kind;
  nlohmann::json payload;
  std::string sessionId;
  std::string targetDeviceId;
};

std::string Encode(const AuthMessage &message);
std::string Encode(const StreamSignal &signal);
std::string EncodeHeartbeat();

struct IceServer {
  std::vector<std::string> urls;
  std::optional<std::string> username;
  std::optional<std::string> credential;
};

// What the plan lets this month's relay carry; nothing is no limit.
struct RelayQuota {
  std::optional<double> bitrateMbps;
  std::optional<int64_t> fileBytes;
  std::optional<int64_t> remainingBytes;
};

// Someone else watching on a grant this PC's owner gave, as the gateway read it from their token.
struct StreamGuest {
  // Control only when the grant says exactly that; anything else is to watch.
  bool control = false;
  // Milliseconds since 1970; guest_renewed moves it on.
  double expiresAt = 0;
  std::string grantId;
  std::optional<std::string> name;
};

// Gateway → device. fromDeviceId is stamped by the gateway, never trusted from the peer.
struct StreamSignalDelivery {
  std::string fromDeviceId;
  std::optional<std::vector<IceServer>> iceServers;
  std::string kind;
  nlohmann::json payload;
  std::optional<RelayQuota> relayQuota;
  std::optional<bool> relayUnavailable;
  std::string sessionId;
  // On open and guest_renewed, when the viewer is not one of the owner's devices.
  std::optional<StreamGuest> guest = std::nullopt;

  // payload.reason of a reject, from the peer or the gateway (busy, target_offline, …).
  std::optional<std::string> RejectReason() const;
};

struct AuthSuccess {};
struct AuthFailed { std::string reason; };
struct AuthExpired {};
struct HeartbeatAck {};
// Everything the publisher does not handle (tool calls, tunnels…): it never asks for them.
struct Other { std::string type; };

using Incoming = std::variant<AuthSuccess, AuthFailed, AuthExpired, HeartbeatAck, StreamSignalDelivery, Other>;

// Nothing for what is not a JSON object with a type, or a stream signal of the wrong shape.
std::optional<Incoming> ParseIncoming(std::string_view text);

}  // namespace lobe::gateway
