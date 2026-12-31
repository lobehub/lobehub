#pragma once

#include <chrono>
#include <cstdint>
#include <filesystem>
#include <functional>
#include <map>
#include <memory>
#include <mutex>
#include <optional>
#include <string>
#include <vector>

#include "common/Crypto.h"
#include "common/SerialQueue.h"
#include "gateway/GatewayClient.h"
#include "helper/HelperProtocol.h"
#include "helper/PipeServer.h"
#include "stream/SessionManager.h"

namespace lobe::app {

// What the install fixed: who may use this publisher, against which server, and the secret the app
// proves the pipe with.
struct Pinned {
  std::wstring userSid;
  std::string userId;
  std::string serverUrl;
  crypto::Bytes pipeSecret;
  // The Device Gateway the app was signed in to at install: sign-ins pointing elsewhere are refused.
  std::string gatewayUrl;
};

// The proof the app sends for the publisher's nonce (hex): HMAC-SHA256 of "app:" + nonce.
std::string AppProof(const crypto::Bytes &secret, const std::string &nonce);

// The scheme, host and port of a URL, lower-cased; empty when it is not http(s).
std::string OriginOf(const std::string &url);

// The publisher process, as the Mac helper's runtime (StreamHelper/HelperRuntime.swift) is: the
// app's link over a pipe only the pinned user can open, the gateway connection it signs in, the
// stream sessions, and consent. Windows adds a challenge: the app's first message is a nonce the
// publisher answers under the install's secret, and nothing is taken before it (the pipe's name
// could have been taken by another process before the publisher started). Gateway sign-ins are
// taken only for the pinned user and server. Without the app, only a viewer holding a credential
// the app issued earlier gets in; when the app is gone for longer than the grace period, sessions
// end and the gateway connection closes.
class PublisherRuntime {
 public:
  struct Options {
    std::wstring pipeName = L"\\\\.\\pipe\\lobehub-remote-control";
    Pinned pinned;
    std::string version;
    std::string connectionId;
    std::string hostname;
    stream::DesktopPlatform *platform = nullptr;
    gateway::WebSocketFactory sockets;
    std::function<std::function<void(const stream::InputMessage &)>()> openInput;
    // Who is watching, for the presence pill.
    std::function<void(const std::vector<helper::PublishingSession> &)> onPublishing;
    // The app's language, when its hello names one.
    std::function<void(const std::string &)> onLocale;
    std::function<void(const std::string &)> log;
    std::string bindAddress;
    // Where grants the person here ended are kept across restarts; empty keeps them in memory.
    std::filesystem::path refusedGrantsFile;
    std::chrono::milliseconds appGrace{30000};
    std::chrono::milliseconds consentTimeout{35000};
  };

  explicit PublisherRuntime(Options options);
  ~PublisherRuntime();

  bool Start(std::string &error);
  void Stop();
  // The person at the PC ended every session (the presence pill's Disconnect).
  void EndAll();
  // A newer publisher is waiting: `done` runs once nobody is watching (at once if nobody is), so
  // the service can swap it in without cutting a viewer off. Any thread; `done` runs on the queue.
  void RetireWhenIdle(std::function<void()> done);
  // Whether this viewer may see the desktop; `answer` runs once, on the runtime's queue.
  void RequestConsent(const std::string &viewerDeviceId, const std::string &viewerName,
                      const std::optional<std::string> &credential, std::function<void(stream::ConsentAnswer)> answer);

 private:
  struct Pending {
    std::function<void(stream::ConsentAnswer)> answer;
    std::string viewerDeviceId;
    std::optional<std::string> credential;
    uint64_t timer = 0;
  };

  // On queue_.
  void OnLine(const std::string &line);
  void OnAppGone();
  void Handle(const helper::AppToHelper &message);
  void Follow(const std::optional<helper::GatewayConfig> &next);
  void Disconnect();
  void SetReady(bool ready);
  void SessionsChanged();
  void RetireIfIdle();
  void Resolve(int requestId, stream::ConsentAnswer answer);
  bool Knows(const std::string &viewerDeviceId, const std::optional<std::string> &credential) const;
  void Send(const helper::HelperToApp &message);
  void Log(const std::string &line);
  std::shared_ptr<gateway::GatewayClient> Gateway();

  Options options_;
  helper::PipeServer pipe_;
  std::unique_ptr<stream::SessionManager> sessions_;
  std::mutex gatewayMutex_;
  std::shared_ptr<gateway::GatewayClient> gateway_;
  std::optional<helper::GatewayConfig> config_;
  std::map<std::string, helper::UnattendedViewer> viewers_;
  std::map<int, Pending> pending_;
  int nextRequestId_ = 1;
  bool connected_ = false;
  bool verified_ = false;
  std::function<void()> retire_;
  // The publisher's nonce for this connection, once the app's challenge is answered.
  std::string serverNonce_;
  bool app_ = false;
  bool ready_ = false;
  uint64_t graceTimer_ = 0;
  SerialQueue queue_;
};

}  // namespace lobe::app
