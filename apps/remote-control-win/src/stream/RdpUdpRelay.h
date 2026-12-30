#pragma once

#include <cstddef>
#include <cstdint>
#include <functional>
#include <memory>
#include <string>
#include <vector>

#include "stream/Rdp.h"

namespace lobe::stream {

// RDP-UDP (MS-RDPEUDP) between the viewer's rdp-udp track and this PC's own Remote Desktop, beside
// the RdpTunnel that carries the RDP connection: a UDP socket to 127.0.0.1:3389 exists only while an
// attempt is connected (Start … Stop), every datagram is checked against `allowed` both ways, and
// nothing in a datagram is read. Not thread-safe: every call, and every socket event (through
// `post`), runs on one thread, the session queue.
class RdpUdpRelay {
 public:
  // RDP-UDP's datagrams are at most 1232 bytes; the track carries up to this.
  static constexpr size_t kMaxDatagram = 1400;

  struct Deps {
    // One datagram to the viewer; false when it could not be handed over.
    std::function<bool(const uint8_t *, size_t)> send;
    // Desktop access is granted and the link permits RDP.
    std::function<bool()> allowed;
    std::function<std::unique_ptr<RdpDatagramSocket>(RdpDatagramSocket::Events)> connect;
    // Runs the function later on the relay's thread.
    std::function<void(std::function<void()>)> post;
    // One line when a run ends: what went each way and what was dropped.
    std::function<void(const std::string &)> log;
  };
  struct Counts {
    uint64_t toPc = 0;
    uint64_t toViewer = 0;
    uint64_t dropped = 0;
  };

  explicit RdpUdpRelay(Deps deps);
  ~RdpUdpRelay();
  RdpUdpRelay(const RdpUdpRelay &) = delete;
  RdpUdpRelay &operator=(const RdpUdpRelay &) = delete;

  // An RDP attempt connected: opens the socket.
  void Start();
  // It ended: the socket goes, and nothing is relayed until the next Start.
  void Stop();
  void FromViewer(const uint8_t *data, size_t size);
  bool Running() const { return socket_ != nullptr; }
  Counts counts() const { return counts_; }

 private:
  void FromPc(uint64_t serial, const std::vector<uint8_t> &datagram);

  Deps deps_;
  std::unique_ptr<RdpDatagramSocket> socket_;
  uint64_t serial_ = 0;
  Counts counts_;
  Counts run_;
  // Expires with the relay; socket events posted before that check it.
  std::shared_ptr<RdpUdpRelay *> life_ = std::make_shared<RdpUdpRelay *>(this);
};

}  // namespace lobe::stream
