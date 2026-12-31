#include "stream/SessionManager.h"

#include <algorithm>
#include <cmath>

namespace lobe::stream {

using nlohmann::json;

namespace {

double EpochMs() {
  using namespace std::chrono;
  return static_cast<double>(duration_cast<milliseconds>(system_clock::now().time_since_epoch()).count());
}

// The gateway takes no token good for longer, so neither does a PC whose clock runs behind.
constexpr double kMaxGuestMs = 15 * 60 * 1000;
// How often a guest's end is checked against the wall clock: a wait alone stops while the PC sleeps.
constexpr double kGuestCheckMs = 1000;

// Reasons the viewer acts on, which go with a reject; a guest also has to know whether asking again
// makes sense.
bool ToldTo(const std::string &reason, bool guest) {
  return reason == "host_restarting" ||
         (guest && (reason == "disconnected_on_host" || reason == "grant_expired" || reason == "host_reconnected"));
}

std::optional<std::string> PayloadString(const json &payload, const char *key) {
  if (!payload.is_object()) return std::nullopt;
  auto it = payload.find(key);
  if (it == payload.end() || !it->is_string()) return std::nullopt;
  return it->get<std::string>();
}

}  // namespace

SessionManager::SessionManager(DesktopPlatform &platform, Handlers handlers, SessionTiming timing, std::string bindAddress,
                               std::filesystem::path refusedGrantsFile)
    : platform_(platform), handlers_(std::move(handlers)), timing_(timing), bindAddress_(std::move(bindAddress)),
      refusedGrants_(std::move(refusedGrantsFile)) {}

SessionManager::~SessionManager() {
  EndAll("host_stopped");
  queue_.Shutdown();
}

void SessionManager::Handle(gateway::StreamSignalDelivery delivery) {
  queue_.Post([this, delivery = std::move(delivery)] { OnSignal(delivery); });
}

void SessionManager::End(const std::string &sessionId) {
  queue_.Post([this, sessionId] { Finish(sessionId, "disconnected_on_host", true); });
}

void SessionManager::GatewayConnected() {
  queue_.Post([this] {
    std::vector<std::string> guests;
    for (const auto &[id, session] : sessions_) {
      if (session->guest) guests.push_back(id);
    }
    for (const auto &id : guests) Finish(id, "host_reconnected", true);
  });
}

void SessionManager::EndAll(const std::string &reason) {
  queue_.Sync([this, reason] {
    std::vector<std::string> ids;
    for (const auto &[id, session] : sessions_) ids.push_back(id);
    for (const auto &id : ids) Finish(id, reason, true);
  });
}

std::vector<helper::PublishingSession> SessionManager::Publishing() {
  std::vector<helper::PublishingSession> out;
  queue_.Sync([&] {
    for (const auto &[id, session] : sessions_) {
      if (!session->viewerName) continue;
      helper::PublishingSession entry;
      entry.id = id;
      entry.startedAt = session->startedAt;
      entry.viewerName = *session->viewerName;
      if (session->streaming) entry.source = helper::SessionSource{"display", std::nullopt};
      if (session->guest) entry.guest = session->guest->control ? "control" : "view";
      out.push_back(std::move(entry));
    }
  });
  std::sort(out.begin(), out.end(), [](const auto &a, const auto &b) { return a.startedAt < b.startedAt; });
  return out;
}

void SessionManager::OnSignal(const gateway::StreamSignalDelivery &message) {
  if (message.kind == "open") {
    if (auto reason = Refusal(message)) {
      Log("stream session " + message.sessionId + ": guest turned down: " + *reason);
      Send("reject", {{"reason", *reason}}, message.sessionId, message.fromDeviceId);
      return;
    }
    std::vector<std::string> replaced;
    for (const auto &[id, session] : sessions_) {
      if (session->peer == message.fromDeviceId) replaced.push_back(id);
    }
    for (const auto &id : replaced) Finish(id, "replaced", false);
    Start(message);
    return;
  }
  auto it = sessions_.find(message.sessionId);
  if (it == sessions_.end() || it->second->peer != message.fromDeviceId) return;
  Session &session = *it->second;
  if (message.kind == "offer" || message.kind == "answer") {
    if (auto sdp = PayloadString(message.payload, "sdp")) session.rtc->SetRemoteDescription(*sdp, message.kind);
  } else if (message.kind == "candidate") {
    auto candidate = PayloadString(message.payload, "candidate");
    auto mid = PayloadString(message.payload, "mid");
    if (candidate && mid) session.rtc->AddRemoteCandidate(*candidate, *mid);
  } else if (message.kind == "guest_renewed") {
    if (message.guest && session.guest && message.guest->grantId == session.guest->grantId) {
      session.guest->expiresAt = message.guest->expiresAt;
      WatchGuest(session);
    }
  } else if (message.kind == "close") {
    Finish(session.id, PayloadString(message.payload, "reason").value_or("peer_closed"), false);
  } else if (message.kind == "reject") {
    Finish(session.id, message.RejectReason().value_or("rejected"), false);
  }
}

std::optional<std::string> SessionManager::Refusal(const gateway::StreamSignalDelivery &open) {
  if (!open.guest) {
    // Named a guest by the gateway without the grant that says what it may do.
    return open.fromDeviceId.rfind("guest:", 0) == 0 ? std::optional<std::string>("not_granted") : std::nullopt;
  }
  if (refusedGrants_.Contains(open.guest->grantId, EpochMs())) return "disconnected_on_host";
  if (open.guest->expiresAt <= EpochMs()) return "grant_expired";
  return std::nullopt;
}

void SessionManager::WatchGuest(Session &session) {
  if (session.guestTimer) queue_.Cancel(session.guestTimer);
  double now = EpochMs();
  session.guest->expiresAt = std::min(session.guest->expiresAt, now + kMaxGuestMs);
  double left = std::max(0.0, session.guest->expiresAt - now);
  auto wait = std::chrono::milliseconds(static_cast<int64_t>(std::ceil(std::min(left, kGuestCheckMs))));
  session.guestTimer = queue_.PostAfter(wait, [this, sessionId = session.id] {
    auto it = sessions_.find(sessionId);
    if (it == sessions_.end()) return;
    it->second->guestTimer = 0;
    if (it->second->guest->expiresAt <= EpochMs()) Finish(sessionId, "grant_expired", true);
    else WatchGuest(*it->second);
  });
}

void SessionManager::Start(const gateway::StreamSignalDelivery &open) {
  const std::string sessionId = open.sessionId;
  const std::string peer = open.fromDeviceId;
  auto servers = IceServersFrom(open.iceServers.value_or(std::vector<gateway::IceServer>{}));

  PeerSession::Handlers peerHandlers;
  peerHandlers.localDescription = [this, sessionId, peer](std::string sdp, std::string type) {
    queue_.Post([this, sessionId, peer, sdp = std::move(sdp), type = std::move(type)] {
      if (sessions_.count(sessionId)) Send(type == "offer" ? "offer" : "answer", {{"sdp", sdp}, {"type", type}}, sessionId, peer);
    });
  };
  peerHandlers.localCandidate = [this, sessionId, peer](std::string candidate, std::string mid) {
    queue_.Post([this, sessionId, peer, candidate = std::move(candidate), mid = std::move(mid)] {
      if (sessions_.count(sessionId)) Send("candidate", {{"candidate", candidate}, {"mid", mid}}, sessionId, peer);
    });
  };
  peerHandlers.state = [this, sessionId](std::string state) {
    queue_.Post([this, sessionId, state = std::move(state)] { StateChanged(sessionId, state); });
  };
  peerHandlers.control = [this, sessionId](ControlMessage message) {
    WithController(sessionId, [message = std::move(message)](DesktopController &controller) { controller.OnControl(message); });
  };
  peerHandlers.input = [this, sessionId](InputMessage message) {
    WithController(sessionId, [message = std::move(message)](DesktopController &controller) { controller.OnInput(message); });
  };
  peerHandlers.stats = [this, sessionId](CongestionSignal signal) {
    WithController(sessionId, [signal](DesktopController &controller) { controller.OnStats(signal); });
  };
  peerHandlers.keyframeRequest = [this, sessionId] {
    WithController(sessionId, [](DesktopController &controller) { controller.OnKeyframeRequest(); });
  };
  peerHandlers.clipboard = [this, sessionId](std::vector<uint8_t> data, bool binary) {
    WithController(sessionId, [data = std::move(data), binary](DesktopController &controller) {
      controller.OnClipboard(data, binary);
    });
  };
  peerHandlers.files = [this, sessionId](std::vector<uint8_t> data, bool binary) {
    WithController(sessionId, [data = std::move(data), binary](DesktopController &controller) { controller.OnFiles(data, binary); });
  };
  peerHandlers.rdp = [this, sessionId](std::vector<uint8_t> data, bool binary) {
    WithController(sessionId, [data = std::move(data), binary](DesktopController &controller) { controller.OnRdp(data, binary); });
  };
  peerHandlers.rdpClosed = [this, sessionId] {
    WithController(sessionId, [](DesktopController &controller) { controller.OnRdpClosed(); });
  };

  std::string error;
  auto rtc = PeerSession::Create(servers, bindAddress_, std::move(peerHandlers), error);
  if (!rtc) {
    Log("stream session " + sessionId + ": could not create a PeerConnection: " + error);
    Send("reject", {{"reason", "publisher_failed"}}, sessionId, peer);
    return;
  }
  auto session = std::make_unique<Session>();
  session->id = sessionId;
  session->peer = peer;
  session->startedAt = EpochMs();
  session->rtc = std::move(rtc);
  session->guest = open.guest;

  DesktopController::Deps deps;
  deps.platform = &platform_;
  deps.peer = session->rtc.get();
  deps.post = [this, sessionId](std::function<void(DesktopController &)> work) { WithController(sessionId, std::move(work)); };
  deps.postAfter = [this, sessionId](std::chrono::milliseconds delay, std::function<void(DesktopController &)> work) {
    queue_.PostAfter(delay, [this, sessionId, work = std::move(work)] {
      auto it = sessions_.find(sessionId);
      if (it != sessions_.end() && it->second->controller) work(*it->second->controller);
    });
  };
  if (open.guest) deps.guest = open.guest->control ? GuestAccess::Control : GuestAccess::View;
  deps.requestConsent = [this, peer, isGuest = open.guest.has_value()](const std::string &viewerName,
                                                                       const std::optional<std::string> &credential,
                                                                       std::function<void(ConsentAnswer)> answer) {
    // The owner agreed to this grant where it was asked for; nobody need be at this PC.
    if (isGuest) {
      answer(ConsentAnswer{true, std::nullopt});
      return;
    }
    if (!handlers_.requestConsent) {
      answer(ConsentAnswer{});
      return;
    }
    handlers_.requestConsent(peer, viewerName, credential, std::move(answer));
  };
  deps.publishing = [this, sessionId](const std::string &viewerName, bool streaming) {
    auto it = sessions_.find(sessionId);
    if (it == sessions_.end()) return;
    // A guest goes by the name of its account, not by what its app calls itself.
    const auto &guest = it->second->guest;
    it->second->viewerName = guest && guest->name ? *guest->name : viewerName;
    it->second->streaming = streaming;
    if (handlers_.changed) handlers_.changed();
  };
  deps.openInput = handlers_.openInput;
  if (open.relayQuota) {
    deps.relayBitrateMbps = open.relayQuota->bitrateMbps;
    deps.relayFileBytes = open.relayQuota->fileBytes;
  }
  session->controller = std::make_unique<DesktopController>(std::move(deps));

  session->connectTimer = queue_.PostAfter(timing_.connectTimeout, [this, sessionId] {
    auto it = sessions_.find(sessionId);
    if (it == sessions_.end()) return;
    it->second->connectTimer = 0;
    Finish(sessionId, "connect_timeout", true);
  });
  Log("stream session " + sessionId + ": opened by " + peer + ", " + std::to_string(servers.size()) + " ICE server(s)");
  PeerSession *rtcPointer = session->rtc.get();
  sessions_[sessionId] = std::move(session);
  if (open.guest) WatchGuest(*sessions_[sessionId]);
  rtcPointer->Start();
}

void SessionManager::StateChanged(const std::string &sessionId, const std::string &state) {
  auto it = sessions_.find(sessionId);
  if (it == sessions_.end()) return;
  Session &session = *it->second;
  Log("stream session " + sessionId + ": peer " + state);
  if (session.disconnectTimer) queue_.Cancel(session.disconnectTimer);
  session.disconnectTimer = 0;
  if (state == "connected") {
    if (session.connectTimer) queue_.Cancel(session.connectTimer);
    session.connectTimer = 0;
  } else if (state == "disconnected" || state == "closed") {
    // Closed from the other end: its own word on why may still be on its way, or never come.
    session.disconnectTimer = queue_.PostAfter(timing_.disconnectGrace, [this, sessionId] {
      auto it = sessions_.find(sessionId);
      if (it == sessions_.end()) return;
      it->second->disconnectTimer = 0;
      Finish(sessionId, "connection_lost", true);
    });
  } else if (state == "failed") {
    Finish(sessionId, "connection_failed", true);
  }
}

void SessionManager::Finish(const std::string &sessionId, const std::string &reason, bool notifyPeer) {
  auto it = sessions_.find(sessionId);
  if (it == sessions_.end()) return;
  std::unique_ptr<Session> session = std::move(it->second);
  sessions_.erase(it);
  if (session->connectTimer) queue_.Cancel(session->connectTimer);
  if (session->disconnectTimer) queue_.Cancel(session->disconnectTimer);
  if (session->guestTimer) queue_.Cancel(session->guestTimer);
  // A token still good for minutes must not let a guest the person here disconnected straight back in.
  if (session->guest && reason == "disconnected_on_host" && !refusedGrants_.Add(session->guest->grantId, EpochMs()))
    Log("could not save the grant refused here; it is refused until this program restarts");
  if (notifyPeer) {
    // A plain close reads as the PC ending it.
    if (ToldTo(reason, session->guest.has_value())) Send("reject", {{"reason", reason}}, session->id, session->peer);
    else Send("close", json(), session->id, session->peer);
  }
  Log("stream session " + session->id + " ended: " + reason);
  // Capture and input first, then the PeerConnection they send on.
  session->controller->Close();
  session->controller.reset();
  session->rtc.reset();
  if (session->viewerName && handlers_.changed) handlers_.changed();
}

void SessionManager::Send(const std::string &kind, json payload, const std::string &sessionId, const std::string &peer) {
  if (handlers_.send) handlers_.send(gateway::StreamSignal{kind, std::move(payload), sessionId, peer});
}

void SessionManager::Log(const std::string &line) {
  if (handlers_.log) handlers_.log(line);
}

void SessionManager::WithController(const std::string &sessionId, std::function<void(DesktopController &)> work) {
  queue_.Post([this, sessionId, work = std::move(work)] {
    auto it = sessions_.find(sessionId);
    if (it != sessions_.end() && it->second->controller) work(*it->second->controller);
  });
}

}  // namespace lobe::stream
