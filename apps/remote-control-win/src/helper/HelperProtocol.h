#pragma once

// The local link to LobeHub's main process: newline-delimited JSON, the same messages as the Mac
// helper (apps/stream-mac HelperProtocol.swift) and the app (apps/desktop/src/main/modules/
// streaming/native/protocol.ts). All three test the shared fixtures in that folder's __fixtures__.

#include <cstdint>
#include <map>
#include <optional>
#include <string>
#include <string_view>
#include <variant>
#include <vector>

namespace lobe::helper {

// Bumped whenever a message changes shape; an app and a helper that disagree do not talk.
constexpr int kProtocolVersion = 1;
// One line may not exceed this; a peer sending more is cut off.
constexpr size_t kMaxLineBytes = 1024 * 1024;

struct GatewayConfig {
  std::string deviceId;
  std::string gatewayUrl;
  std::string serverUrl;
  std::string token;
  std::string userId;
  // Windows: LobeHub's own proxy (http(s)://[user:password@]host:port), which its gateway connection
  // goes through; the publisher runs as SYSTEM and sees no proxy of the user's.
  std::optional<std::string> proxy;
  bool operator==(const GatewayConfig &) const = default;
};

struct UnattendedViewer {
  double grantedAt = 0;
  // SHA-256 of the credential, hex; the credential itself lives only on the viewer.
  std::string hash;
  std::string name;
  bool operator==(const UnattendedViewer &) const = default;
};

struct SessionSource {
  // display, window, android or simulator; every kind but display has a name.
  std::string kind;
  std::optional<std::string> name;
};

struct PublishingSession {
  std::string id;
  std::optional<SessionSource> source;
  double startedAt = 0;
  std::string viewerName;
  std::optional<std::vector<std::string>> windows;
  // What someone else watching on a grant may do, view or control; absent for the owner's own devices.
  std::optional<std::string> guest = std::nullopt;
};

// App → helper.
namespace app {
// Windows: `locale` is the app's language, for what the publisher shows on screen.
struct Hello { std::string appVersion; int protocol = 0; std::optional<std::string> locale; };
// Signed in (or the token was refreshed); no config when signed out.
struct Gateway { std::optional<GatewayConfig> config; };
struct Viewers { std::map<std::string, UnattendedViewer> viewers; };
struct ViewerCredentials { std::map<std::string, std::string> credentials; };
struct ConsentResult { int requestId = 0; bool granted = false; std::optional<std::string> credential; };
struct EndSession { std::string sessionId; };
struct OpenViewer { std::string deviceId; std::string name; std::optional<bool> relayOnly; std::optional<std::string> udid; };
struct ShowPermissions { std::optional<std::string> locale; };
struct Keep {};
struct Stop {};
struct Retire {};
// Windows: the app's first message, a fresh random nonce (hex) the publisher must answer before the
// app sends anything else (the pipe's name could have been taken by another process).
struct Challenge { std::string nonce; };
// Windows: the app's answer to the publisher's nonce, HMAC-SHA256 of "app:" + that nonce under the
// secret, hex. Both ends prove the secret: a program of the same user that opens the pipe gets nothing
// done without it.
struct ChallengeProof { std::string mac; };
}  // namespace app

using AppToHelper = std::variant<app::Hello, app::Gateway, app::Viewers, app::ViewerCredentials, app::ConsentResult,
                                 app::EndSession, app::OpenViewer, app::ShowPermissions, app::Keep, app::Stop,
                                 app::Retire, app::Challenge, app::ChallengeProof>;

// Helper → app.
namespace out {
struct Welcome { std::string helperVersion; int64_t pid = 0; int protocol = kProtocolVersion; };
struct GatewayStatus { bool ready = false; };
struct ConsentRequest { int requestId = 0; std::string viewerDeviceId; std::string viewerName; std::optional<std::string> credential; };
struct Publishing { std::vector<PublishingSession> sessions; };
struct LocalNetworkDenied {};
struct PermissionNeeded { std::string permission; };
struct ViewerCredential { std::string deviceId; std::string credential; };
// Windows: HMAC-SHA256 of the nonce under the secret the app handed over at install, hex.
// `nonce` is the publisher's own, which the app answers with a ChallengeProof.
struct ChallengeResponse { std::string mac; std::string nonce; };
}  // namespace out

using HelperToApp = std::variant<out::Welcome, out::GatewayStatus, out::ConsentRequest, out::Publishing,
                                 out::LocalNetworkDenied, out::PermissionNeeded, out::ViewerCredential, out::ChallengeResponse>;

// Nothing for a line that is not JSON, names an unknown type or has a field of the wrong shape.
std::optional<AppToHelper> DecodeAppToHelper(std::string_view line);
std::optional<HelperToApp> DecodeHelperToApp(std::string_view line);

// One line of JSON, without the newline.
std::string Encode(const AppToHelper &message);
std::string Encode(const HelperToApp &message);

}  // namespace lobe::helper
