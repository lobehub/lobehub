#pragma once

#include <cstdint>
#include <functional>
#include <memory>
#include <optional>
#include <string>
#include <vector>

#include "stream/FileReceiver.h"

namespace lobe::stream {

// One TCP connection to this PC's own Remote Desktop. Reads are asked for one at a time, so the
// tunnel decides how far the PC may run ahead of the viewer.
class RdpSocket {
 public:
  // From the socket's thread, never inside the call that made the socket, nothing after Close.
  struct Events {
    std::function<void()> connected;
    // One read: at most 16 KiB.
    std::function<void(std::vector<uint8_t>)> data;
    // The bytes of one Write reached the socket, or could not.
    std::function<void(bool ok)> written;
    // Refused, timed out, reset or closed by Remote Desktop; the last event.
    std::function<void()> ended;
  };

  virtual ~RdpSocket() = default;
  // Asks for the next chunk, once connected.
  virtual void Read() = 0;
  virtual void Write(std::vector<uint8_t> bytes) = 0;
  // Returns once the socket's thread is gone.
  virtual void Close() = 0;
};

// One UDP socket connected to this PC's own Remote Desktop (127.0.0.1:3389), for RDP-UDP: the
// viewer's FreeRDP speaks it through the stream's rdp-udp track.
class RdpDatagramSocket {
 public:
  struct Events {
    // One datagram from Remote Desktop, from the socket's thread; nothing after Close.
    std::function<void(std::vector<uint8_t>)> datagram;
  };
  virtual ~RdpDatagramSocket() = default;
  // False when it was dropped (no room on the way to Remote Desktop).
  virtual bool Send(std::vector<uint8_t> datagram) = 0;
  // Returns once the socket's thread is gone.
  virtual void Close() = 0;
};

// How a drop over Remote Desktop went: whether something took the files, and why not when known.
struct RdpDropOutcome {
  bool dropped = false;
  std::string error;
};

// What Remote Desktop over the stream needs from this PC.
class RdpHost {
 public:
  virtual ~RdpHost() = default;
  // Remote Desktop is turned on, and the service keeps this publisher in its session through an RDP
  // sign-in (an older service would stop it as the session leaves the console).
  virtual bool Available() = 0;
  // Dials 127.0.0.1:3389. Nothing the viewer sends picks the address.
  virtual std::unique_ptr<RdpSocket> Connect(RdpSocket::Events events) = 0;
  // A UDP socket to 127.0.0.1:3389 for RDP-UDP; null where there is none. Nothing the viewer sends
  // picks the address either.
  virtual std::unique_ptr<RdpDatagramSocket> ConnectUdp(RdpDatagramSocket::Events events) {
    (void)events;
    return nullptr;
  }
  // A tunnel started (true) or stopped (false) carrying a Remote Desktop connection. While any does,
  // the service keeps the publisher in its session; once the last ends, it hands the session back to
  // the console.
  virtual void Carrying(bool carrying) = 0;
  // This process's session is the one at the console, where the screen can be captured.
  virtual bool AtConsole() = 0;
  // What the person who turned remote control on signs in to Remote Desktop with: for a Microsoft
  // account MicrosoftAccount\<email>, else their Windows user name. The viewer's sign-in sheet starts
  // with it; empty when it cannot be told.
  virtual std::string Account() { return {}; }
  // Whether this PC can set the frame rate its Remote Desktop sessions are composed at (SetFrameRate).
  virtual bool SetsFrameRate() { return false; }
  // Asks for 30 (Windows' own) or 60 fps from the next connection on (stream/RdpFrameRate.h); true
  // once that rate is what sessions get.
  virtual bool SetFrameRate(int fps) {
    (void)fps;
    return false;
  }
  // Drops files from the viewer's LobeHub drive (\\tsclient\LobeHub\<name>, names already checked)
  // at x, y of the screen of the Remote Desktop session the tunnel signed in to, as the person
  // signed in there; `done` once, on any thread.
  virtual void Drop(int x, int y, std::vector<std::string> names, std::function<void(RdpDropOutcome)> done) {
    (void)x;
    (void)y;
    (void)names;
    done({false, "This PC cannot drop files over Remote Desktop."});
  }
  // A drag left the viewer's picture at x, y (physical pixels of the Remote Desktop session's screen,
  // its edge) with the button held: catch it there and, when it carries files, tell `files` what they
  // are, then copy them into the viewer's folder (\\tsclient\LobeHub\.drag-out\<id>) and tell `copied`.
  // `files` once (empty when no file drag came, then `copied` never), on any thread.
  struct DragFile {
    std::string name;
    uint64_t size = 0;
    bool folder = false;
  };
  virtual void DragOut(int x, int y, uint32_t id, std::function<void(std::vector<DragFile>)> files,
                       std::function<void(bool copied, std::string error)> copied) {
    (void)x;
    (void)y;
    (void)id;
    (void)copied;
    files({});
  }
  // What files let go at x, y (0..1 of the Remote Desktop session's screen) would land in, as the
  // person signed in there sees it; `done` once, on any thread, with nothing when it cannot be told.
  virtual void DropTargetAt(double x, double y, std::function<void(std::optional<DropTarget>)> done) {
    (void)x;
    (void)y;
    done(std::nullopt);
  }
};

}  // namespace lobe::stream
