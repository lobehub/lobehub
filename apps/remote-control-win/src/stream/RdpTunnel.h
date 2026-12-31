#pragma once

#include <cstdint>
#include <functional>
#include <memory>
#include <optional>
#include <vector>

#include "stream/Policy.h"
#include "stream/Rdp.h"

namespace lobe::stream {

// Encrypted RDP multiplexes graphics and files. A relay with per-file or video limits needs the
// standard stream, where those limits can be enforced.
bool PermitsRdp(std::optional<Link> link, std::optional<double> relayBitrateMbps, std::optional<int64_t> relayFileBytes);

namespace rdp {
// rdp-v1: [opcode][attempt, u32 BE][up to 16 KiB].
constexpr uint8_t kOpen = 1;
constexpr uint8_t kReady = 2;
constexpr uint8_t kData = 3;
constexpr uint8_t kAck = 4;
constexpr uint8_t kClose = 5;
constexpr size_t kMaxChunk = 16 * 1024;
// Outstanding chunks each way.
constexpr int kWindow = 32;
}  // namespace rdp

// One consented Windows desktop over the rdp-v1 channel, as transport/rdpTunnel.ts carries it for
// the Electron publisher: the viewer's OPEN dials this PC's own Remote Desktop, never a host or port
// it names, and bytes go both ways in chunks. Each direction has 32 chunks outstanding, and a chunk
// is acknowledged only once the destination socket took it, so neither the SCTP queue nor the
// socket grows with a slow file transfer. One attempt at a time; anything out of protocol ends it
// with CLOSE. Not thread-safe: every call, and every socket event (through `post`), runs on one
// thread, the session queue.
class RdpTunnel {
 public:
  struct Deps {
    // One frame on the channel; false when it could not be handed over.
    std::function<bool(const std::vector<uint8_t> &)> send;
    std::function<bool()> channelOpen;
    // Desktop access is granted and the link permits RDP; checked on every frame.
    std::function<bool()> allowed;
    // The desktop is now carried over RDP (true), or no longer.
    std::function<void(bool)> onSwitch;
    std::function<std::unique_ptr<RdpSocket>(RdpSocket::Events)> connect;
    // Runs the function later on the tunnel's thread.
    std::function<void(std::function<void()>)> post;
  };

  explicit RdpTunnel(Deps deps);
  ~RdpTunnel();
  RdpTunnel(const RdpTunnel &) = delete;
  RdpTunnel &operator=(const RdpTunnel &) = delete;

  void OnMessage(const uint8_t *data, size_t size, bool binary);
  // The channel closed: the socket goes with it.
  void OnChannelClosed();
  // Ends the attempt (telling the viewer while the channel is open) and takes nothing after.
  void Close();
  // An attempt is connected to Remote Desktop.
  bool Streaming() const;

 private:
  struct Attempt {
    uint32_t id = 0;
    uint64_t serial = 0;
    int incoming = 0;
    int outgoing = 0;
    bool ready = false;
    bool reading = false;
    std::unique_ptr<RdpSocket> socket;
  };

  void Send(uint8_t op, uint32_t id, const uint8_t *payload = nullptr, size_t size = 0);
  void Open(uint32_t id);
  void Pump();
  void End();
  bool Current(uint64_t serial) const;
  void OnConnected(uint64_t serial);
  void OnData(uint64_t serial, std::vector<uint8_t> bytes);
  void OnWritten(uint64_t serial, bool ok);

  Deps deps_;
  std::unique_ptr<Attempt> active_;
  uint64_t nextSerial_ = 0;
  bool closed_ = false;
  // Expires with the tunnel; socket events posted before that check it.
  std::shared_ptr<RdpTunnel *> life_ = std::make_shared<RdpTunnel *>(this);
};

}  // namespace lobe::stream
