#include "helper/HelperProtocol.h"

#include <cmath>
#include <nlohmann/json.hpp>
#include <stdexcept>

namespace lobe::helper {
namespace {

using nlohmann::json;

struct BadShape : std::runtime_error {
  BadShape() : std::runtime_error("bad shape") {}
};

const json &Field(const json &object, const char *key) {
  auto it = object.find(key);
  if (it == object.end()) throw BadShape();
  return *it;
}

std::string String(const json &object, const char *key, bool nonEmpty = false) {
  const json &value = Field(object, key);
  if (!value.is_string()) throw BadShape();
  auto text = value.get<std::string>();
  if (nonEmpty && text.empty()) throw BadShape();
  return text;
}

std::optional<std::string> OptionalString(const json &object, const char *key) {
  auto it = object.find(key);
  if (it == object.end() || it->is_null()) return std::nullopt;
  if (!it->is_string()) throw BadShape();
  return it->get<std::string>();
}

bool Bool(const json &object, const char *key) {
  const json &value = Field(object, key);
  if (!value.is_boolean()) throw BadShape();
  return value.get<bool>();
}

int64_t Integer(const json &object, const char *key) {
  const json &value = Field(object, key);
  if (value.is_number_integer()) return value.get<int64_t>();
  if (value.is_number_float()) {
    double number = value.get<double>();
    if (std::floor(number) == number && std::fabs(number) < 9e15) return static_cast<int64_t>(number);
  }
  throw BadShape();
}

double Number(const json &object, const char *key) {
  const json &value = Field(object, key);
  if (!value.is_number()) throw BadShape();
  return value.get<double>();
}

// Whole numbers (epoch milliseconds) as integers, as JavaScript and Swift write them.
json NumberJson(double value) {
  if (std::floor(value) == value && std::fabs(value) < 9e15) return static_cast<int64_t>(value);
  return value;
}

std::map<std::string, std::string> StringMap(const json &value) {
  if (!value.is_object()) throw BadShape();
  std::map<std::string, std::string> out;
  for (auto it = value.begin(); it != value.end(); ++it) {
    if (!it.value().is_string()) throw BadShape();
    out[it.key()] = it.value().get<std::string>();
  }
  return out;
}

GatewayConfig GatewayFrom(const json &value) {
  if (!value.is_object()) throw BadShape();
  return {String(value, "deviceId", true), String(value, "gatewayUrl", true), String(value, "serverUrl", true),
          String(value, "token", true), String(value, "userId", true), OptionalString(value, "proxy")};
}

PublishingSession SessionFrom(const json &value) {
  if (!value.is_object()) throw BadShape();
  PublishingSession session;
  session.id = String(value, "id");
  session.startedAt = Number(value, "startedAt");
  session.viewerName = String(value, "viewerName");
  if (auto it = value.find("source"); it != value.end() && !it->is_null()) {
    if (!it->is_object()) throw BadShape();
    SessionSource source{String(*it, "kind"), OptionalString(*it, "name")};
    if (source.kind != "display" && !source.name) throw BadShape();
    session.source = source;
  }
  if (auto it = value.find("windows"); it != value.end() && !it->is_null()) {
    if (!it->is_array()) throw BadShape();
    std::vector<std::string> windows;
    for (const auto &title : *it) {
      if (!title.is_string()) throw BadShape();
      windows.push_back(title.get<std::string>());
    }
    session.windows = windows;
  }
  session.guest = OptionalString(value, "guest");
  if (session.guest && *session.guest != "view" && *session.guest != "control") throw BadShape();
  return session;
}

json SessionJson(const PublishingSession &session) {
  json value = {{"id", session.id}, {"startedAt", NumberJson(session.startedAt)}, {"viewerName", session.viewerName}};
  if (session.source) {
    json source = {{"kind", session.source->kind}};
    if (session.source->name) source["name"] = *session.source->name;
    value["source"] = source;
  }
  if (session.windows) value["windows"] = *session.windows;
  if (session.guest) value["guest"] = *session.guest;
  return value;
}

template <class... Ts> struct Overloaded : Ts... { using Ts::operator()...; };
template <class... Ts> Overloaded(Ts...) -> Overloaded<Ts...>;

// 32 bytes as lower-case hex: nonces and HMACs.
std::string Hex32(std::string text) {
  if (text.size() != 64 || text.find_first_not_of("0123456789abcdef") != std::string::npos) throw BadShape();
  return text;
}

AppToHelper AppFrom(const json &value) {
  const std::string type = String(value, "type");
  if (type == "hello")
    return app::Hello{String(value, "appVersion"), static_cast<int>(Integer(value, "protocol")), OptionalString(value, "locale")};
  if (type == "gateway") {
    auto it = value.find("config");
    if (it == value.end() || it->is_null()) return app::Gateway{};
    return app::Gateway{GatewayFrom(*it)};
  }
  if (type == "viewers") {
    const json &viewers = Field(value, "viewers");
    if (!viewers.is_object()) throw BadShape();
    app::Viewers message;
    for (auto it = viewers.begin(); it != viewers.end(); ++it) {
      if (!it.value().is_object()) throw BadShape();
      message.viewers[it.key()] = {Number(it.value(), "grantedAt"), String(it.value(), "hash"), String(it.value(), "name")};
    }
    return message;
  }
  if (type == "viewer-credentials") return app::ViewerCredentials{StringMap(Field(value, "credentials"))};
  if (type == "consent-result")
    return app::ConsentResult{static_cast<int>(Integer(value, "requestId")), Bool(value, "granted"),
                              OptionalString(value, "credential")};
  if (type == "end-session") return app::EndSession{String(value, "sessionId")};
  if (type == "open-viewer") {
    app::OpenViewer message{String(value, "deviceId", true), String(value, "name"), std::nullopt, OptionalString(value, "udid")};
    if (auto it = value.find("relayOnly"); it != value.end() && !it->is_null()) {
      if (!it->is_boolean()) throw BadShape();
      message.relayOnly = it->get<bool>();
    }
    return message;
  }
  if (type == "show-permissions") return app::ShowPermissions{OptionalString(value, "locale")};
  if (type == "keep") return app::Keep{};
  if (type == "stop") return app::Stop{};
  if (type == "retire") return app::Retire{};
  if (type == "challenge") return app::Challenge{Hex32(String(value, "nonce", true))};
  if (type == "challenge-proof") return app::ChallengeProof{Hex32(String(value, "mac", true))};
  throw BadShape();
}

HelperToApp HelperFrom(const json &value) {
  const std::string type = String(value, "type");
  if (type == "welcome")
    return out::Welcome{String(value, "helperVersion"), Integer(value, "pid"), static_cast<int>(Integer(value, "protocol"))};
  if (type == "gateway-status") return out::GatewayStatus{Bool(value, "ready")};
  if (type == "consent-request")
    return out::ConsentRequest{static_cast<int>(Integer(value, "requestId")), String(value, "viewerDeviceId"),
                               String(value, "viewerName"), OptionalString(value, "credential")};
  if (type == "publishing") {
    const json &sessions = Field(value, "sessions");
    if (!sessions.is_array()) throw BadShape();
    out::Publishing message;
    for (const auto &session : sessions) message.sessions.push_back(SessionFrom(session));
    return message;
  }
  if (type == "local-network-denied") return out::LocalNetworkDenied{};
  if (type == "permission-needed") return out::PermissionNeeded{String(value, "permission")};
  if (type == "viewer-credential") return out::ViewerCredential{String(value, "deviceId", true), String(value, "credential", true)};
  if (type == "challenge-response") return out::ChallengeResponse{Hex32(String(value, "mac", true)), Hex32(String(value, "nonce", true))};
  throw BadShape();
}

template <typename T, typename From> std::optional<T> Decode(std::string_view line, From from) {
  json value = json::parse(line.begin(), line.end(), nullptr, false);
  if (value.is_discarded() || !value.is_object()) return std::nullopt;
  try {
    return from(value);
  } catch (const std::exception &) {
    return std::nullopt;
  }
}

}  // namespace

std::optional<AppToHelper> DecodeAppToHelper(std::string_view line) { return Decode<AppToHelper>(line, AppFrom); }

std::optional<HelperToApp> DecodeHelperToApp(std::string_view line) { return Decode<HelperToApp>(line, HelperFrom); }

std::string Encode(const AppToHelper &message) {
  json value = std::visit(
      Overloaded{
          [](const app::Hello &m) {
            json v = {{"type", "hello"}, {"appVersion", m.appVersion}, {"protocol", m.protocol}};
            if (m.locale) v["locale"] = *m.locale;
            return v;
          },
          [](const app::Gateway &m) {
            json v = {{"type", "gateway"}};
            if (m.config)
              v["config"] = {{"deviceId", m.config->deviceId}, {"gatewayUrl", m.config->gatewayUrl},
                             {"serverUrl", m.config->serverUrl}, {"token", m.config->token}, {"userId", m.config->userId}};
            if (m.config && m.config->proxy) v["config"]["proxy"] = *m.config->proxy;
            return v;
          },
          [](const app::Viewers &m) {
            json viewers = json::object();
            for (const auto &[id, viewer] : m.viewers)
              viewers[id] = {{"grantedAt", NumberJson(viewer.grantedAt)}, {"hash", viewer.hash}, {"name", viewer.name}};
            return json{{"type", "viewers"}, {"viewers", viewers}};
          },
          [](const app::ViewerCredentials &m) { return json{{"type", "viewer-credentials"}, {"credentials", m.credentials}}; },
          [](const app::ConsentResult &m) {
            json v = {{"type", "consent-result"}, {"requestId", m.requestId}, {"granted", m.granted}};
            if (m.credential) v["credential"] = *m.credential;
            return v;
          },
          [](const app::EndSession &m) { return json{{"type", "end-session"}, {"sessionId", m.sessionId}}; },
          [](const app::OpenViewer &m) {
            json v = {{"type", "open-viewer"}, {"deviceId", m.deviceId}, {"name", m.name}};
            if (m.relayOnly) v["relayOnly"] = *m.relayOnly;
            if (m.udid) v["udid"] = *m.udid;
            return v;
          },
          [](const app::ShowPermissions &m) {
            json v = {{"type", "show-permissions"}};
            if (m.locale) v["locale"] = *m.locale;
            return v;
          },
          [](const app::Keep &) { return json{{"type", "keep"}}; },
          [](const app::Stop &) { return json{{"type", "stop"}}; },
          [](const app::Retire &) { return json{{"type", "retire"}}; },
          [](const app::Challenge &m) { return json{{"type", "challenge"}, {"nonce", m.nonce}}; },
          [](const app::ChallengeProof &m) { return json{{"type", "challenge-proof"}, {"mac", m.mac}}; },
      },
      message);
  return value.dump(-1, ' ', false, json::error_handler_t::replace);
}

std::string Encode(const HelperToApp &message) {
  json value = std::visit(
      Overloaded{
          [](const out::Welcome &m) {
            return json{{"type", "welcome"}, {"helperVersion", m.helperVersion}, {"pid", m.pid}, {"protocol", m.protocol}};
          },
          [](const out::GatewayStatus &m) { return json{{"type", "gateway-status"}, {"ready", m.ready}}; },
          [](const out::ConsentRequest &m) {
            json v = {{"type", "consent-request"}, {"requestId", m.requestId}, {"viewerDeviceId", m.viewerDeviceId},
                      {"viewerName", m.viewerName}};
            if (m.credential) v["credential"] = *m.credential;
            return v;
          },
          [](const out::Publishing &m) {
            json sessions = json::array();
            for (const auto &session : m.sessions) sessions.push_back(SessionJson(session));
            return json{{"type", "publishing"}, {"sessions", sessions}};
          },
          [](const out::LocalNetworkDenied &) { return json{{"type", "local-network-denied"}}; },
          [](const out::PermissionNeeded &m) { return json{{"type", "permission-needed"}, {"permission", m.permission}}; },
          [](const out::ViewerCredential &m) {
            return json{{"type", "viewer-credential"}, {"deviceId", m.deviceId}, {"credential", m.credential}};
          },
          [](const out::ChallengeResponse &m) { return json{{"type", "challenge-response"}, {"mac", m.mac}, {"nonce", m.nonce}}; },
      },
      message);
  return value.dump(-1, ' ', false, json::error_handler_t::replace);
}

}  // namespace lobe::helper
