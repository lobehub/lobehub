#include "stream/RdpUdpRelay.h"

namespace lobe::stream {

RdpUdpRelay::RdpUdpRelay(Deps deps) : deps_(std::move(deps)) {}

RdpUdpRelay::~RdpUdpRelay() {
  life_.reset();
  Stop();
}

void RdpUdpRelay::Start() {
  if (socket_ || !deps_.allowed()) return;
  uint64_t serial = ++serial_;
  std::weak_ptr<RdpUdpRelay *> life = life_;
  RdpDatagramSocket::Events events;
  events.datagram = [post = deps_.post, life, serial](std::vector<uint8_t> datagram) {
    post([life, serial, datagram = std::move(datagram)] {
      if (auto alive = life.lock()) (*alive)->FromPc(serial, datagram);
    });
  };
  run_ = {};
  socket_ = deps_.connect(std::move(events));
}

void RdpUdpRelay::Stop() {
  if (!socket_) return;
  // A datagram posted before this belongs to the run that ended.
  serial_++;
  auto socket = std::move(socket_);
  socket->Close();
  if (deps_.log)
    deps_.log("rdp-udp: " + std::to_string(run_.toPc) + " to the PC, " + std::to_string(run_.toViewer) + " to the viewer, " +
              std::to_string(run_.dropped) + " dropped");
}

void RdpUdpRelay::FromViewer(const uint8_t *data, size_t size) {
  if (!socket_ || size == 0 || size > kMaxDatagram || !deps_.allowed()) {
    counts_.dropped++;
    run_.dropped++;
    return;
  }
  if (!socket_->Send(std::vector<uint8_t>(data, data + size))) {
    counts_.dropped++;
    run_.dropped++;
    return;
  }
  counts_.toPc++;
  run_.toPc++;
}

void RdpUdpRelay::FromPc(uint64_t serial, const std::vector<uint8_t> &datagram) {
  if (!socket_ || serial != serial_) return;
  if (datagram.empty() || datagram.size() > kMaxDatagram || !deps_.allowed() || !deps_.send(datagram.data(), datagram.size())) {
    counts_.dropped++;
    run_.dropped++;
    return;
  }
  counts_.toViewer++;
  run_.toViewer++;
}

}  // namespace lobe::stream
