#include "gateway/GatewayMessages.h"

#include <cctype>

namespace lobe::gateway {
namespace {

using nlohmann::json;

std::string Trim(std::string_view text) {
  size_t start = 0;
  size_t end = text.size();
  while (start < end && std::isspace(static_cast<unsigned char>(text[start]))) start++;
  while (end > start && std::isspace(static_cast<unsigned char>(text[end - 1]))) end--;
  return std::string(text.substr(start, end - start));
}

// RFC 3986 unreserved characters stay; everything else is %XX of its UTF-8 bytes.
std::string Escape(const std::string &value) {
  static const char *hex = "0123456789ABCDEF";
  std::string out;
  for (unsigned char c : value) {
    if (std::isalnum(c) || c == '-' || c == '_' || c == '.' || c == '~') {
      out += static_cast<char>(c);
    } else {
      out += '%';
      out += hex[c >> 4];
      out += hex[c & 15];
    }
  }
  return out;
}

std::optional<std::string> OptionalString(const json &object, const char *key) {
  auto it = object.find(key);
  if (it == object.end() || !it->is_string()) return std::nullopt;
  return it->get<std::string>();
}

}  // namespace

std::optional<std::string> WebSocketUrl(std::string_view rawBase, const Query &query) {
  std::string base = Trim(rawBase);
  size_t schemeEnd = base.find("://");
  if (schemeEnd == std::string::npos) return std::nullopt;
  std::string scheme = base.substr(0, schemeEnd);
  for (char &c : scheme) c = static_cast<char>(std::tolower(static_cast<unsigned char>(c)));
  if (scheme != "https" && scheme != "http") return std::nullopt;
  std::string rest = base.substr(schemeEnd + 3);
  size_t authorityEnd = rest.find_first_of("/?#");
  std::string authority = rest.substr(0, authorityEnd);
  if (authority.empty()) return std::nullopt;
  std::string path;
  if (authorityEnd != std::string::npos && rest[authorityEnd] == '/') {
    size_t pathEnd = rest.find_first_of("?#", authorityEnd);
    path = rest.substr(authorityEnd, pathEnd == std::string::npos ? std::string::npos : pathEnd - authorityEnd);
  }
  while (!path.empty() && path.back() == '/') path.pop_back();
  std::string url = (scheme == "https" ? "wss://" : "ws://") + authority + path + "/ws?connectionId=" +
                    Escape(query.connectionId) + "&deviceId=" + Escape(query.deviceId);
  auto add = [&](const char *name, const std::optional<std::string> &value) {
    if (value) url += std::string("&") + name + "=" + Escape(*value);
  };
  add("hostname", query.hostname);
  add("platform", query.platform);
  add("channel", query.channel);
  add("clientVersion", query.clientVersion);
  // A workspace device routes to the workspace principal; otherwise the personal one.
  if (query.workspaceId) add("workspaceId", query.workspaceId);
  else add("userId", query.userId);
  return url;
}

std::string Encode(const AuthMessage &message) {
  json value = {{"type", "auth"}, {"token", message.token}};
  if (message.tokenType) value["tokenType"] = *message.tokenType;
  if (message.clientVersion) value["clientVersion"] = *message.clientVersion;
  if (message.capabilities) {
    json streaming = {{"desktop", message.capabilities->desktop}, {"simulator", message.capabilities->simulator}};
    if (message.capabilities->guests) streaming["guests"] = true;
    value["capabilities"] = {{"streaming", streaming}};
  }
  return value.dump(-1, ' ', false, json::error_handler_t::replace);
}

std::string Encode(const StreamSignal &signal) {
  json value = {{"type", "stream_signal"}, {"kind", signal.kind}, {"sessionId", signal.sessionId}, {"targetDeviceId", signal.targetDeviceId}};
  if (!signal.payload.is_null()) value["payload"] = signal.payload;
  return value.dump(-1, ' ', false, json::error_handler_t::replace);
}

std::string EncodeHeartbeat() { return R"({"type":"heartbeat"})"; }

std::optional<std::string> StreamSignalDelivery::RejectReason() const {
  if (kind != "reject" || !payload.is_object()) return std::nullopt;
  return OptionalString(payload, "reason");
}

std::optional<Incoming> ParseIncoming(std::string_view text) {
  json value = json::parse(text.begin(), text.end(), nullptr, false);
  if (value.is_discarded() || !value.is_object()) return std::nullopt;
  auto type = OptionalString(value, "type");
  if (!type) return std::nullopt;
  if (*type == "auth_success") return AuthSuccess{};
  if (*type == "auth_failed") return AuthFailed{OptionalString(value, "reason").value_or("Unknown reason")};
  if (*type == "auth_expired") return AuthExpired{};
  if (*type == "heartbeat_ack") return HeartbeatAck{};
  if (*type != "stream_signal") return Other{*type};

  StreamSignalDelivery delivery;
  auto from = OptionalString(value, "fromDeviceId");
  auto kind = OptionalString(value, "kind");
  auto session = OptionalString(value, "sessionId");
  if (!from || !kind || !session) return std::nullopt;
  delivery.fromDeviceId = *from;
  delivery.kind = *kind;
  delivery.sessionId = *session;
  if (auto it = value.find("payload"); it != value.end()) delivery.payload = *it;
  if (auto it = value.find("guest"); it != value.end() && !it->is_null()) {
    // A guest whose grant cannot be read is dropped whole, never taken for one of the owner's devices.
    if (!it->is_object()) return std::nullopt;
    auto access = OptionalString(*it, "access");
    auto grant = OptionalString(*it, "grantId");
    auto expires = it->find("expiresAt");
    if (!access || !grant || expires == it->end() || !expires->is_number()) return std::nullopt;
    delivery.guest = StreamGuest{*access == "control", expires->get<double>(), *grant, OptionalString(*it, "name")};
  }
  if (auto it = value.find("relayUnavailable"); it != value.end() && it->is_boolean()) delivery.relayUnavailable = it->get<bool>();
  if (auto it = value.find("relayQuota"); it != value.end() && it->is_object()) {
    RelayQuota quota;
    if (auto q = it->find("bitrateMbps"); q != it->end() && q->is_number()) quota.bitrateMbps = q->get<double>();
    if (auto q = it->find("fileBytes"); q != it->end() && q->is_number()) quota.fileBytes = q->get<int64_t>();
    if (auto q = it->find("remainingBytes"); q != it->end() && q->is_number()) quota.remainingBytes = q->get<int64_t>();
    delivery.relayQuota = quota;
  }
  if (auto it = value.find("iceServers"); it != value.end() && it->is_array()) {
    std::vector<IceServer> servers;
    for (const auto &entry : *it) {
      if (!entry.is_object()) return std::nullopt;
      IceServer server;
      auto urls = entry.find("urls");
      if (urls == entry.end()) return std::nullopt;
      if (urls->is_string()) {
        server.urls.push_back(urls->get<std::string>());
      } else if (urls->is_array()) {
        for (const auto &url : *urls) {
          if (!url.is_string()) return std::nullopt;
          server.urls.push_back(url.get<std::string>());
        }
      } else {
        return std::nullopt;
      }
      server.username = OptionalString(entry, "username");
      server.credential = OptionalString(entry, "credential");
      servers.push_back(std::move(server));
    }
    delivery.iceServers = std::move(servers);
  }
  return delivery;
}

}  // namespace lobe::gateway
