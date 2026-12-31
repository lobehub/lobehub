#pragma once

#include <chrono>
#include <cstdint>
#include <memory>
#include <mutex>
#include <optional>
#include <string>
#include <vector>

#include "common/SerialQueue.h"
#include "media/WindowsDropProbe.h"
#include "stream/Rdp.h"

namespace lobe::media {

// A TCP connection to 127.0.0.1:`port` with Nagle off, on a thread of its own; refused, unanswered
// within `timeout`, reset or closed, it ends.
std::unique_ptr<stream::RdpSocket> ConnectLoopback(uint16_t port, stream::RdpSocket::Events events,
                                                   std::chrono::milliseconds timeout = std::chrono::seconds(8));

// A UDP socket connected to 127.0.0.1:`port`, on a thread of its own, for RDP-UDP.
std::unique_ptr<stream::RdpDatagramSocket> ConnectLoopbackUdp(uint16_t port, stream::RdpDatagramSocket::Events events);

// Remote Desktop takes connections: fDenyTSConnections is 0, the policy's value winning over the
// local one, as Windows reads them.
bool RemoteDesktopEnabled();

// What Windows says about one of its sessions, for finding the one a tunnel signed in to.
struct RdpSessionFacts {
  uint32_t id = 0;
  // WTSActive: someone is signed in and connected.
  bool active = false;
  // WTSClientProtocolType: 0 the console, 2 Remote Desktop.
  int protocol = 0;
  // The client connected from 127.0.0.1 or ::1, as every tunnel does (it dials Remote Desktop here).
  bool loopback = false;
};

// The session files dropped over Remote Desktop go to: the active Remote Desktop session a tunnel
// connected (from loopback); else the only active Remote Desktop session, the tunnel's whatever
// address Windows reports; none when that is not clear.
std::optional<uint32_t> PickDropSession(const std::vector<RdpSessionFacts> &sessions);
// A WTS_CLIENT_ADDRESS (family, Address bytes) names this PC itself.
bool IsLoopbackClient(uint32_t family, const uint8_t address[20]);
// This PC's sessions as PickDropSession reads them.
std::vector<RdpSessionFacts> RdpSessions();

// This PC's Remote Desktop, and the two events the service handed the publisher (--rdp-event,
// --handback-event): the first is set while any tunnel carries a Remote Desktop connection, the
// second once the last one ended. Without them (an older service) RDP is never offered, since that
// service would stop the publisher as the RDP sign-in moves its session off the console.
class WindowsRdp : public stream::RdpHost {
 public:
  // `userSid`: who turned remote control on, whose account the viewer signs in with.
  WindowsRdp(void *carryingEvent, void *handBackEvent, std::wstring userSid);
  ~WindowsRdp() override;
  bool Available() override;
  bool SetsFrameRate() override { return true; }
  bool SetFrameRate(int fps) override;
  std::unique_ptr<stream::RdpSocket> Connect(stream::RdpSocket::Events events) override;
  std::unique_ptr<stream::RdpDatagramSocket> ConnectUdp(stream::RdpDatagramSocket::Events events) override;
  void Carrying(bool carrying) override;
  bool AtConsole() override;
  std::string Account() override;
  // As the person signed in to the Remote Desktop session (WindowsRdpDrop.cc).
  void Drop(int x, int y, std::vector<std::string> names, std::function<void(stream::RdpDropOutcome)> done) override;
  // As the person signed in to the Remote Desktop session (WindowsRdpDragOut.cc).
  void DragOut(int x, int y, uint32_t id, std::function<void(std::vector<DragFile>)> files,
               std::function<void(bool copied, std::string error)> copied) override;
  // From a probe in that session, as the person signed in there (WindowsRdpDrop.cc).
  void DropTargetAt(double x, double y, std::function<void(std::optional<stream::DropTarget>)> done) override;

 private:
  void *carrying_;
  void *handBack_;
  std::wstring userSid_;
  std::mutex mutex_;
  int tunnels_ = 0;
  // One drop at a time: each moves that session's pointer.
  SerialQueue drops_;
  // The latest point asked about and not answered yet: one asked meanwhile replaces it, and the one it
  // replaced is never answered (the viewer only shows the latest).
  struct Hover {
    double x = 0;
    double y = 0;
    std::function<void(std::optional<stream::DropTarget>)> done;
  };
  std::mutex hoverMutex_;
  std::optional<Hover> hover_;
  // Used on hovers_ only, which goes first when this goes.
  DropProbe probe_;
  SerialQueue hovers_;
};

}  // namespace lobe::media
