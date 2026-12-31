#pragma once

#include <chrono>
#include <cstdint>
#include <filesystem>
#include <functional>
#include <map>
#include <memory>
#include <optional>
#include <string>
#include <vector>

#include "common/SerialQueue.h"
#include "gateway/GatewayMessages.h"
#include "helper/HelperProtocol.h"
#include "stream/Desktop.h"
#include "stream/DesktopController.h"
#include "stream/PeerSession.h"
#include "stream/RefusedGrants.h"

namespace lobe::stream {

struct SessionTiming {
  std::chrono::milliseconds connectTimeout{30000};
  std::chrono::milliseconds disconnectGrace{10000};
};

// The publisher's sessions over its own gateway connection, as the Mac helper runs them
// (apps/stream-mac HelperSessions.swift): an open starts a session (a viewer reopening replaces its
// previous one), offer/answer/candidate signals reach its PeerConnection, and it ends when the peer
// closes or rejects, never connects, stays disconnected, or the app or the person at the PC ends it.
// A guest (someone the owner gave a grant) is let in by the grant instead of the question at the PC,
// kept to what it allows, and ends with it.
class SessionManager {
 public:
  struct Handlers {
    // Out over the gateway connection.
    std::function<void(gateway::StreamSignal)> send;
    // Whether this viewer may see the desktop; `answer` may be called from any thread, once.
    std::function<void(const std::string &viewerDeviceId, const std::string &viewerName,
                       const std::optional<std::string> &credential, std::function<void(ConsentAnswer)> answer)>
        requestConsent;
    // The desktop's input for a session that streams it.
    std::function<std::function<void(const InputMessage &)>()> openInput;
    // Who is watching changed (Publishing()).
    std::function<void()> changed;
    std::function<void(const std::string &)> log;
  };

  SessionManager(DesktopPlatform &platform, Handlers handlers, SessionTiming timing = {}, std::string bindAddress = {},
                 std::filesystem::path refusedGrantsFile = {});
  ~SessionManager();

  void Handle(gateway::StreamSignalDelivery delivery);
  // The app or the person at the PC ended it: the viewer is told.
  void End(const std::string &sessionId);
  // The gateway connection is new, and with it the gateway's record of who is watching is gone: a grant
  // taken back now would not reach a guest that streams on, so guests open again.
  void GatewayConnected();
  // Ends every session and returns once each is closed.
  void EndAll(const std::string &reason);
  // The sessions a viewer has said hello on, oldest first.
  std::vector<helper::PublishingSession> Publishing();

 private:
  struct Session {
    std::string id;
    std::string peer;
    double startedAt = 0;
    std::optional<std::string> viewerName;
    bool streaming = false;
    std::unique_ptr<PeerSession> rtc;
    std::unique_ptr<DesktopController> controller;
    uint64_t connectTimer = 0;
    uint64_t disconnectTimer = 0;
    std::optional<gateway::StreamGuest> guest;
    uint64_t guestTimer = 0;
  };

  // All on queue_.
  void OnSignal(const gateway::StreamSignalDelivery &delivery);
  void Start(const gateway::StreamSignalDelivery &open);
  // Why this open is not let in, before anything starts.
  std::optional<std::string> Refusal(const gateway::StreamSignalDelivery &open);
  // Ends the guest here when its grant runs out, whether or not the gateway can still be heard.
  void WatchGuest(Session &session);
  void StateChanged(const std::string &sessionId, const std::string &state);
  void Finish(const std::string &sessionId, const std::string &reason, bool notifyPeer);
  void Send(const std::string &kind, nlohmann::json payload, const std::string &sessionId, const std::string &peer);
  void Log(const std::string &line);
  // Runs `work` on the queue against the session's controller, if the session still exists.
  void WithController(const std::string &sessionId, std::function<void(DesktopController &)> work);

  DesktopPlatform &platform_;
  Handlers handlers_;
  SessionTiming timing_;
  std::string bindAddress_;
  RefusedGrants refusedGrants_;
  std::map<std::string, std::unique_ptr<Session>> sessions_;
  // Last, so it stops before the sessions are destroyed.
  SerialQueue queue_;
};

}  // namespace lobe::stream
