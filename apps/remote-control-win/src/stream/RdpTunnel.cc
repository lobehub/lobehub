#include "stream/RdpTunnel.h"

#include <algorithm>

namespace lobe::stream {

bool PermitsRdp(std::optional<Link> link, std::optional<double> relayBitrateMbps, std::optional<int64_t> relayFileBytes) {
  return link == Link::Direct || link == Link::Lan || (!relayBitrateMbps && !relayFileBytes);
}

RdpTunnel::RdpTunnel(Deps deps) : deps_(std::move(deps)) {}

RdpTunnel::~RdpTunnel() {
  life_.reset();
  Close();
}

bool RdpTunnel::Streaming() const { return active_ && active_->ready; }

void RdpTunnel::Close() {
  if (closed_) return;
  End();
  closed_ = true;
}

void RdpTunnel::OnChannelClosed() {
  // Nothing can be told over a closed channel.
  closed_ = true;
  End();
}

void RdpTunnel::Send(uint8_t op, uint32_t id, const uint8_t *payload, size_t size) {
  if (closed_ || !deps_.channelOpen()) return;
  std::vector<uint8_t> frame(5 + size);
  frame[0] = op;
  frame[1] = uint8_t(id >> 24);
  frame[2] = uint8_t(id >> 16);
  frame[3] = uint8_t(id >> 8);
  frame[4] = uint8_t(id);
  if (size) std::copy(payload, payload + size, frame.begin() + 5);
  // A frame libdatachannel refused cannot be sent again without corrupting the byte stream.
  if (!deps_.send(frame)) Close();
}

void RdpTunnel::OnMessage(const uint8_t *data, size_t size, bool binary) {
  if (closed_ || !binary || size < 5) return;
  uint8_t op = data[0];
  uint32_t id = uint32_t(data[1]) << 24 | uint32_t(data[2]) << 16 | uint32_t(data[3]) << 8 | data[4];
  if (op == rdp::kOpen && size == 5) {
    if (active_ && active_->id == id) return;
    if (active_ || !deps_.allowed()) {
      Send(rdp::kClose, id);
      return;
    }
    Open(id);
    return;
  }
  if (!active_ || active_->id != id) return;
  if (!deps_.allowed() || !active_->ready) {
    End();
    return;
  }
  Attempt &attempt = *active_;
  if (op == rdp::kAck && size == 5 && attempt.outgoing > 0) {
    attempt.outgoing--;
    Pump();
  } else if (op == rdp::kData && size > 5 && size <= rdp::kMaxChunk + 5 && attempt.incoming < rdp::kWindow) {
    attempt.incoming++;
    attempt.socket->Write(std::vector<uint8_t>(data + 5, data + size));
  } else {
    End();
  }
}

void RdpTunnel::Open(uint32_t id) {
  auto attempt = std::make_unique<Attempt>();
  attempt->id = id;
  uint64_t serial = attempt->serial = ++nextSerial_;
  active_ = std::move(attempt);
  // Socket events run on the tunnel's thread, and not at all once the tunnel is gone.
  std::weak_ptr<RdpTunnel *> life = life_;
  auto later = [post = deps_.post, life](std::function<void(RdpTunnel &)> work) {
    post([life, work = std::move(work)] {
      if (auto alive = life.lock()) work(**alive);
    });
  };
  RdpSocket::Events events;
  events.connected = [later, serial] { later([serial](RdpTunnel &self) { self.OnConnected(serial); }); };
  events.data = [later, serial](std::vector<uint8_t> bytes) {
    later([serial, bytes = std::move(bytes)](RdpTunnel &self) { self.OnData(serial, bytes); });
  };
  events.written = [later, serial](bool ok) { later([serial, ok](RdpTunnel &self) { self.OnWritten(serial, ok); }); };
  events.ended = [later, serial] {
    later([serial](RdpTunnel &self) {
      if (self.Current(serial)) self.End();
    });
  };
  auto socket = deps_.connect(std::move(events));
  if (!active_ || active_->serial != serial) {
    if (socket) socket->Close();
    return;
  }
  active_->socket = std::move(socket);
  if (!active_->socket) End();
}

bool RdpTunnel::Current(uint64_t serial) const { return active_ && active_->serial == serial; }

void RdpTunnel::OnConnected(uint64_t serial) {
  if (!Current(serial) || active_->ready) return;
  if (!deps_.allowed()) {
    End();
    return;
  }
  active_->ready = true;
  uint32_t id = active_->id;
  deps_.onSwitch(true);
  Send(rdp::kReady, id);
  Pump();
}

void RdpTunnel::OnData(uint64_t serial, std::vector<uint8_t> bytes) {
  if (!Current(serial)) return;
  active_->reading = false;
  if (bytes.empty()) {
    End();
    return;
  }
  uint32_t id = active_->id;
  // The socket reads at most a chunk; anything longer still goes out in chunks the viewer takes.
  for (size_t at = 0; at < bytes.size() && Current(serial); at += rdp::kMaxChunk) {
    active_->outgoing++;
    Send(rdp::kData, id, bytes.data() + at, std::min(rdp::kMaxChunk, bytes.size() - at));
  }
  Pump();
}

void RdpTunnel::OnWritten(uint64_t serial, bool ok) {
  if (!Current(serial)) return;
  if (!ok) {
    End();
    return;
  }
  active_->incoming--;
  Send(rdp::kAck, active_->id);
}

// Asks the socket for the next chunk while the viewer has room for it.
void RdpTunnel::Pump() {
  if (!active_ || !active_->ready || active_->reading || active_->outgoing >= rdp::kWindow) return;
  active_->reading = true;
  active_->socket->Read();
}

void RdpTunnel::End() {
  if (!active_) return;
  std::unique_ptr<Attempt> attempt = std::move(active_);
  if (attempt->socket) attempt->socket->Close();
  Send(rdp::kClose, attempt->id);
  if (attempt->ready) deps_.onSwitch(false);
}

}  // namespace lobe::stream
