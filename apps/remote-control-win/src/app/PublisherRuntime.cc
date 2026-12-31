#include "app/PublisherRuntime.h"

#include <windows.h>

#include <algorithm>
#include <cctype>

namespace lobe::app {

std::string OriginOf(const std::string &url) {
  size_t schemeEnd = url.find("://");
  if (schemeEnd == std::string::npos) return {};
  std::string scheme = url.substr(0, schemeEnd);
  std::transform(scheme.begin(), scheme.end(), scheme.begin(), [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
  if (scheme != "http" && scheme != "https") return {};
  std::string authority = url.substr(schemeEnd + 3, url.find_first_of("/?#", schemeEnd + 3) - (schemeEnd + 3));
  if (authority.empty() || authority.find('@') != std::string::npos) return {};
  std::transform(authority.begin(), authority.end(), authority.begin(), [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
  if (scheme == "https" && authority.size() > 4 && authority.substr(authority.size() - 4) == ":443") authority.resize(authority.size() - 4);
  if (scheme == "http" && authority.size() > 3 && authority.substr(authority.size() - 3) == ":80") authority.resize(authority.size() - 3);
  return scheme + "://" + authority;
}

std::string AppProof(const crypto::Bytes &secret, const std::string &nonce) {
  return crypto::Hex(crypto::HmacSha256(secret, "app:" + nonce));
}

namespace {

// ws(s) and http(s) name the same host: the gateway is configured as either.
std::string GatewayOrigin(std::string url) {
  if (url.rfind("wss://", 0) == 0) url = "https://" + url.substr(6);
  else if (url.rfind("ws://", 0) == 0) url = "http://" + url.substr(5);
  return OriginOf(url);
}

}  // namespace

PublisherRuntime::PublisherRuntime(Options options) : options_(std::move(options)) {}

PublisherRuntime::~PublisherRuntime() { Stop(); }

bool PublisherRuntime::Start(std::string &error) {
  stream::SessionManager::Handlers handlers;
  handlers.send = [this](gateway::StreamSignal signal) {
    if (auto gateway = Gateway()) gateway->SendStreamSignal(std::move(signal));
  };
  handlers.requestConsent = [this](const std::string &peer, const std::string &name, const std::optional<std::string> &credential,
                                   std::function<void(stream::ConsentAnswer)> answer) {
    RequestConsent(peer, name, credential, std::move(answer));
  };
  handlers.openInput = options_.openInput;
  handlers.changed = [this] { queue_.Post([this] { SessionsChanged(); }); };
  handlers.log = options_.log;
  sessions_ = std::make_unique<stream::SessionManager>(*options_.platform, handlers, stream::SessionTiming{}, options_.bindAddress,
                                                      options_.refusedGrantsFile);

  helper::PipeServer::Callbacks callbacks;
  callbacks.connected = [this] {
    queue_.Post([this] {
      connected_ = true;
      verified_ = false;
      serverNonce_.clear();
    });
  };
  callbacks.line = [this](std::string line) { queue_.Post([this, line = std::move(line)] { OnLine(line); }); };
  callbacks.disconnected = [this] { queue_.Post([this] { OnAppGone(); }); };
  return pipe_.Start(options_.pipeName, options_.pinned.userSid, callbacks, error);
}

void PublisherRuntime::Stop() {
  if (!sessions_) return;
  sessions_->EndAll("host_stopped");
  queue_.Sync([this] {
    for (auto &[id, pending] : pending_) pending.answer(stream::ConsentAnswer{});
    pending_.clear();
    Disconnect();
  });
  sessions_.reset();
  pipe_.Stop();
  queue_.Shutdown();
}

void PublisherRuntime::EndAll() {
  if (sessions_) sessions_->EndAll("disconnected_on_host");
}

void PublisherRuntime::RetireWhenIdle(std::function<void()> done) {
  queue_.Post([this, done = std::move(done)] {
    retire_ = done;
    RetireIfIdle();
  });
}

void PublisherRuntime::RetireIfIdle() {
  if (!retire_ || !sessions_ || !sessions_->Publishing().empty()) return;
  Log("nobody is watching: making way for the newer publisher");
  auto done = std::move(retire_);
  retire_ = nullptr;
  done();
}

void PublisherRuntime::OnLine(const std::string &line) {
  auto message = helper::DecodeAppToHelper(line);
  if (!message) return;
  if (!verified_) {
    // Both ends prove the secret before anything else is taken: the app's challenge first (the pipe
    // could be someone else's), answered with the publisher's own nonce, which the app must answer
    // in turn (the client could be any program of this user). One challenge per connection.
    if (auto *challenge = std::get_if<helper::app::Challenge>(&*message); challenge && serverNonce_.empty()) {
      serverNonce_ = crypto::Hex(crypto::Random(32));
      Send(helper::out::ChallengeResponse{crypto::Hex(crypto::HmacSha256(options_.pinned.pipeSecret, challenge->nonce)), serverNonce_});
    } else if (auto *proof = std::get_if<helper::app::ChallengeProof>(&*message); proof && !serverNonce_.empty()) {
      if (crypto::SameBytes(proof->mac, AppProof(options_.pinned.pipeSecret, serverNonce_))) verified_ = true;
      else Log("a client on the pipe could not prove the secret: ignoring it");
      // A wrong proof leaves this connection unverified for good: no second try on it.
      if (!verified_) serverNonce_ = "spent";
    }
    return;
  }
  Handle(*message);
}

void PublisherRuntime::Handle(const helper::AppToHelper &message) {
  namespace app = helper::app;
  namespace out = helper::out;
  using helper::kProtocolVersion;
  if (auto *hello = std::get_if<app::Hello>(&message)) {
    Send(out::Welcome{options_.version, static_cast<int64_t>(GetCurrentProcessId()), kProtocolVersion});
    if (hello->protocol != kProtocolVersion) return;
    if (hello->locale && options_.onLocale) options_.onLocale(*hello->locale);
    app_ = true;
    if (graceTimer_) queue_.Cancel(graceTimer_);
    graceTimer_ = 0;
    Send(out::GatewayStatus{ready_});
    Send(out::Publishing{sessions_->Publishing()});
    return;
  }
  if (!app_) return;
  if (auto *gateway = std::get_if<app::Gateway>(&message)) {
    Follow(gateway->config);
  } else if (auto *viewers = std::get_if<app::Viewers>(&message)) {
    viewers_ = viewers->viewers;
  } else if (auto *result = std::get_if<app::ConsentResult>(&message)) {
    Resolve(result->requestId, stream::ConsentAnswer{result->granted, result->credential});
  } else if (auto *end = std::get_if<app::EndSession>(&message)) {
    sessions_->End(end->sessionId);
  } else if (std::holds_alternative<app::Stop>(message)) {
    // The person quit LobeHub: nobody is left to ask, and its sign-in goes with it.
    sessions_->EndAll("app_quit");
    Disconnect();
    config_.reset();
  }
}

void PublisherRuntime::OnAppGone() {
  bool wasApp = app_;
  connected_ = false;
  verified_ = false;
  app_ = false;
  // Requests the app never answered fall back to what the publisher knows on its own.
  auto pending = std::move(pending_);
  pending_.clear();
  for (auto &[id, request] : pending) {
    if (request.timer) queue_.Cancel(request.timer);
    request.answer(stream::ConsentAnswer{Knows(request.viewerDeviceId, request.credential), std::nullopt});
  }
  if (!wasApp) return;
  graceTimer_ = queue_.PostAfter(options_.appGrace, [this] {
    graceTimer_ = 0;
    if (app_) return;
    Log("the app is gone: ending sessions and the gateway connection");
    sessions_->EndAll("app_gone");
    Disconnect();
    config_.reset();
  });
}

void PublisherRuntime::Follow(const std::optional<helper::GatewayConfig> &next) {
  if (!next) {
    Disconnect();
    config_.reset();
    return;
  }
  // Only the account, server and gateway this publisher was installed for.
  if (next->userId != options_.pinned.userId || OriginOf(next->serverUrl).empty() ||
      OriginOf(next->serverUrl) != OriginOf(options_.pinned.serverUrl) || GatewayOrigin(next->gatewayUrl).empty() ||
      GatewayOrigin(next->gatewayUrl) != GatewayOrigin(options_.pinned.gatewayUrl)) {
    Log("refused a gateway sign-in for another account, server or gateway");
    return;
  }
  if (config_ && gateway_ && config_->deviceId == next->deviceId && config_->userId == next->userId &&
      config_->gatewayUrl == next->gatewayUrl && config_->proxy == next->proxy) {
    if (config_->token != next->token) Gateway()->UpdateToken(next->token);
    config_ = next;
    return;
  }
  Disconnect();
  config_ = next;
  gateway::GatewayConfig config;
  config.gatewayUrl = next->gatewayUrl;
  config.token = next->token;
  config.deviceId = next->deviceId;
  config.connectionId = options_.connectionId;
  config.userId = next->userId;
  config.hostname = options_.hostname;
  config.clientVersion = options_.version;
  config.capabilities = gateway::Capabilities{true, false, true};
  gateway::GatewayClient::Handlers handlers;
  handlers.status = [this](gateway::GatewayStatus status) {
    bool ready = status == gateway::GatewayStatus::Connected;
    // From here, ahead of any signal that comes over the new connection.
    if (ready) sessions_->GatewayConnected();
    queue_.Post([this, ready] { SetReady(ready); });
  };
  handlers.streamSignal = [this](gateway::StreamSignalDelivery delivery) { sessions_->Handle(std::move(delivery)); };
  handlers.replaced = [this] { queue_.Post([this] { Log("another connection took over this publisher's gateway connection"); }); };
  handlers.authFailed = [this](std::string reason) { queue_.Post([this, reason] { Log("gateway refused the sign-in: " + reason); }); };
  auto client = std::make_shared<gateway::GatewayClient>(
      config, handlers, options_.sockets ? options_.sockets : gateway::WinHttpWebSockets(L"LobeHub-Remote-Control", next->proxy.value_or("")));
  {
    std::lock_guard<std::mutex> lock(gatewayMutex_);
    gateway_ = client;
  }
  client->Connect();
}

void PublisherRuntime::Disconnect() {
  std::shared_ptr<gateway::GatewayClient> previous;
  {
    std::lock_guard<std::mutex> lock(gatewayMutex_);
    previous = std::move(gateway_);
  }
  if (previous) previous->Disconnect();
  SetReady(false);
}

void PublisherRuntime::SetReady(bool ready) {
  if (ready_ == ready) return;
  ready_ = ready;
  if (app_) Send(helper::out::GatewayStatus{ready});
}

void PublisherRuntime::SessionsChanged() {
  if (!sessions_) return;
  auto publishing = sessions_->Publishing();
  if (app_) Send(helper::out::Publishing{publishing});
  if (options_.onPublishing) options_.onPublishing(publishing);
  RetireIfIdle();
}

void PublisherRuntime::RequestConsent(const std::string &viewerDeviceId, const std::string &viewerName,
                                      const std::optional<std::string> &credential, std::function<void(stream::ConsentAnswer)> answer) {
  queue_.Post([this, viewerDeviceId, viewerName, credential, answer = std::move(answer)] {
    if (!app_) {
      answer(stream::ConsentAnswer{Knows(viewerDeviceId, credential), std::nullopt});
      return;
    }
    int id = nextRequestId_++;
    Pending pending{answer, viewerDeviceId, credential, 0};
    pending.timer = queue_.PostAfter(options_.consentTimeout, [this, id] { Resolve(id, stream::ConsentAnswer{}); });
    pending_[id] = std::move(pending);
    Send(helper::out::ConsentRequest{id, viewerDeviceId, viewerName, credential});
  });
}

void PublisherRuntime::Resolve(int requestId, stream::ConsentAnswer answer) {
  auto it = pending_.find(requestId);
  if (it == pending_.end()) return;
  Pending pending = std::move(it->second);
  pending_.erase(it);
  if (pending.timer) queue_.Cancel(pending.timer);
  pending.answer(answer);
}

bool PublisherRuntime::Knows(const std::string &viewerDeviceId, const std::optional<std::string> &credential) const {
  auto it = viewers_.find(viewerDeviceId);
  if (!credential || it == viewers_.end()) return false;
  // Constant-time: the hash comes from the app, the credential from the network.
  return crypto::SameBytes(crypto::Hex(crypto::Sha256(*credential)), it->second.hash);
}

void PublisherRuntime::Send(const helper::HelperToApp &message) { pipe_.Send(helper::Encode(message)); }

void PublisherRuntime::Log(const std::string &line) {
  if (options_.log) options_.log(line);
}

std::shared_ptr<gateway::GatewayClient> PublisherRuntime::Gateway() {
  std::lock_guard<std::mutex> lock(gatewayMutex_);
  return gateway_;
}

}  // namespace lobe::app
