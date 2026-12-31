#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>
#include <wtsapi32.h>

#include "media/WindowsFiles.h"
#include "media/WindowsRdp.h"

namespace lobe::media {
namespace {

// Where the viewer's Mac folder for this PC shows in a Remote Desktop session (Rdp.c names the drive).
constexpr const char *kDrive = "\\\\tsclient\\LobeHub\\";

}  // namespace

std::vector<RdpSessionFacts> RdpSessions() {
  std::vector<RdpSessionFacts> out;
  WTS_SESSION_INFOW *list = nullptr;
  DWORD count = 0;
  if (!WTSEnumerateSessionsW(WTS_CURRENT_SERVER_HANDLE, 0, 1, &list, &count)) return out;
  for (DWORD i = 0; i < count; i++) {
    RdpSessionFacts facts;
    facts.id = list[i].SessionId;
    facts.active = list[i].State == WTSActive;
    LPWSTR buffer = nullptr;
    DWORD bytes = 0;
    if (WTSQuerySessionInformationW(WTS_CURRENT_SERVER_HANDLE, facts.id, WTSClientProtocolType, &buffer, &bytes) &&
        bytes >= sizeof(USHORT))
      facts.protocol = *reinterpret_cast<USHORT *>(buffer);
    if (buffer) WTSFreeMemory(buffer);
    buffer = nullptr;
    if (WTSQuerySessionInformationW(WTS_CURRENT_SERVER_HANDLE, facts.id, WTSClientAddress, &buffer, &bytes) &&
        bytes >= sizeof(WTS_CLIENT_ADDRESS)) {
      auto *address = reinterpret_cast<WTS_CLIENT_ADDRESS *>(buffer);
      facts.loopback = IsLoopbackClient(address->AddressFamily, address->Address);
    }
    if (buffer) WTSFreeMemory(buffer);
    out.push_back(facts);
  }
  WTSFreeMemory(list);
  return out;
}

std::optional<uint32_t> PickDropSession(const std::vector<RdpSessionFacts> &sessions) {
  std::optional<uint32_t> loopback;
  std::optional<uint32_t> only;
  int remote = 0;
  for (const auto &session : sessions) {
    if (!session.active || session.protocol != 2) continue;
    remote++;
    if (!only) only = session.id;
    if (session.loopback && !loopback) loopback = session.id;
  }
  if (loopback) return loopback;
  if (remote == 1) return only;
  return std::nullopt;
}

bool IsLoopbackClient(uint32_t family, const uint8_t address[20]) {
  // IPv4 is in Address[2..5]; IPv6 in Address[0..15].
  if (family == AF_INET) return address[2] == 127;
  if (family != AF_INET6) return false;
  for (int i = 0; i < 15; i++)
    if (address[i] != 0) return false;
  return address[15] == 1;
}

// The drop runs in the Remote Desktop session as the person signed in there, which is often not the
// person at the console (a Remote Desktop sign-in with an account of its own makes a session of its
// own): their screen is what the viewer shows, and \\tsclient is theirs alone. The publisher, as
// SYSTEM, may take their token and start the drop tool there, as it does at the console.
void WindowsRdp::Drop(int x, int y, std::vector<std::string> names, std::function<void(stream::RdpDropOutcome)> done) {
  // The drag is over: its probe goes.
  hovers_.Post([this] { probe_.Close(); });
  drops_.Post([x, y, names = std::move(names), done = std::move(done)] {
    stream::RdpDropOutcome outcome;
    auto session = PickDropSession(RdpSessions());
    HANDLE token = nullptr;
    if (!session) {
      outcome.error = "No Remote Desktop session to drop into.";
    } else if (!WTSQueryUserToken(*session, &token)) {
      outcome.error = "Nobody is signed in to the Remote Desktop session.";
    } else {
      std::vector<std::string> paths;
      paths.reserve(names.size());
      for (const auto &name : names) paths.push_back(kDrive + name);
      auto answer = ParseDropAnswer(LaunchDropTool(token, POINT{x, y}, paths));
      CloseHandle(token);
      if (answer) outcome.dropped = *answer;
      else outcome.error = "The drop on Windows did not finish.";
    }
    done(outcome);
  });
}

// The publisher's own session cannot see the windows of the Remote Desktop session (WindowFromPoint
// answers for its own desktop), so a probe started there as the person signed in answers, kept for
// the drag. Only the session a drop would go to is asked: never one another viewer or the person at
// the PC has, whose apps' names this viewer must not learn.
void WindowsRdp::DropTargetAt(double x, double y, std::function<void(std::optional<stream::DropTarget>)> done) {
  {
    std::lock_guard<std::mutex> lock(hoverMutex_);
    bool queued = hover_.has_value();
    hover_ = Hover{x, y, std::move(done)};
    if (queued) return;
  }
  hovers_.Post([this] {
    std::optional<Hover> next;
    {
      std::lock_guard<std::mutex> lock(hoverMutex_);
      next.swap(hover_);
    }
    if (!next) return;
    auto session = PickDropSession(RdpSessions());
    if (!session) {
      probe_.Close();
      next->done(std::nullopt);
      return;
    }
    next->done(probe_.Ask(*session, next->x, next->y));
  });
}

}  // namespace lobe::media
