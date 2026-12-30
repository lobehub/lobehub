#include <gtest/gtest.h>

#include <deque>
#include <functional>
#include <memory>
#include <string>
#include <vector>

#include "stream/RdpUdpRelay.h"

using namespace lobe::stream;

namespace {

using Bytes = std::vector<uint8_t>;

struct SocketState {
  RdpDatagramSocket::Events events;
  std::vector<Bytes> sent;
  bool closed = false;
  // No room on the way to Remote Desktop.
  bool full = false;
};

struct FakeSocket : RdpDatagramSocket {
  std::shared_ptr<SocketState> state;
  bool Send(std::vector<uint8_t> datagram) override {
    if (state->full) return false;
    state->sent.push_back(std::move(datagram));
    return true;
  }
  void Close() override { state->closed = true; }
};

// The relay with its queue run by hand, a socket per Start, and what reached the viewer.
struct Rig {
  bool allowed = true;
  bool sendOk = true;
  std::deque<std::function<void()>> queue;
  std::vector<std::shared_ptr<SocketState>> sockets;
  std::vector<Bytes> toViewer;
  std::vector<std::string> lines;
  std::unique_ptr<RdpUdpRelay> relay;

  Rig() {
    RdpUdpRelay::Deps deps;
    deps.send = [this](const uint8_t *data, size_t size) {
      toViewer.emplace_back(data, data + size);
      return sendOk;
    };
    deps.allowed = [this] { return allowed; };
    deps.connect = [this](RdpDatagramSocket::Events events) {
      auto made = std::make_unique<FakeSocket>();
      made->state = std::make_shared<SocketState>();
      made->state->events = std::move(events);
      sockets.push_back(made->state);
      return made;
    };
    deps.post = [this](std::function<void()> work) { queue.push_back(std::move(work)); };
    deps.log = [this](const std::string &line) { lines.push_back(line); };
    relay = std::make_unique<RdpUdpRelay>(std::move(deps));
  }
  void Run() {
    while (!queue.empty()) {
      auto next = std::move(queue.front());
      queue.pop_front();
      next();
    }
  }
  void FromViewer(const Bytes &datagram) { relay->FromViewer(datagram.data(), datagram.size()); }
  void FromPc(size_t socket, Bytes datagram) {
    sockets[socket]->events.datagram(std::move(datagram));
    Run();
  }
};

}  // namespace

TEST(RdpUdpRelay, RelaysOnlyWhileAnAttemptIsConnected) {
  Rig rig;
  rig.FromViewer({1, 2, 3});
  EXPECT_TRUE(rig.sockets.empty()) << "no socket before an attempt";

  rig.relay->Start();
  ASSERT_EQ(rig.sockets.size(), 1u);
  rig.relay->Start();
  EXPECT_EQ(rig.sockets.size(), 1u) << "one socket a run";
  rig.FromViewer({4, 5});
  EXPECT_EQ(rig.sockets[0]->sent, std::vector<Bytes>{(Bytes{4, 5})});
  rig.FromPc(0, {6, 7, 8});
  EXPECT_EQ(rig.toViewer, std::vector<Bytes>{(Bytes{6, 7, 8})});

  rig.relay->Stop();
  EXPECT_TRUE(rig.sockets[0]->closed);
  rig.FromViewer({9});
  rig.FromPc(0, {10});
  EXPECT_EQ(rig.sockets[0]->sent.size(), 1u);
  EXPECT_EQ(rig.toViewer.size(), 1u);
  EXPECT_EQ(rig.relay->counts().toPc, 1u);
  EXPECT_EQ(rig.relay->counts().toViewer, 1u);
  EXPECT_EQ(rig.relay->counts().dropped, 2u);
  ASSERT_EQ(rig.lines.size(), 1u);
  EXPECT_EQ(rig.lines[0], "rdp-udp: 1 to the PC, 1 to the viewer, 0 dropped");
}

TEST(RdpUdpRelay, DropsADatagramOfTheRunBeforeOnceANewOneStarts) {
  Rig rig;
  rig.relay->Start();
  // Read before Stop, delivered after the next Start.
  rig.sockets[0]->events.datagram({1});
  rig.relay->Stop();
  rig.relay->Start();
  rig.Run();
  EXPECT_TRUE(rig.toViewer.empty());
  rig.FromPc(1, {2});
  EXPECT_EQ(rig.toViewer, std::vector<Bytes>{(Bytes{2})});
}

TEST(RdpUdpRelay, StopsRelayingOnceTheDesktopIsNoLongerAllowed) {
  Rig rig;
  rig.allowed = false;
  rig.relay->Start();
  EXPECT_TRUE(rig.sockets.empty()) << "no socket for an attempt no longer allowed";
  rig.allowed = true;
  rig.relay->Start();
  rig.allowed = false;
  rig.FromViewer({1});
  rig.FromPc(0, {2});
  EXPECT_TRUE(rig.sockets[0]->sent.empty());
  EXPECT_TRUE(rig.toViewer.empty());
  EXPECT_EQ(rig.relay->counts().dropped, 2u);
}

TEST(RdpUdpRelay, DropsAnEmptyOrOverSizeDatagram) {
  Rig rig;
  rig.relay->Start();
  rig.FromViewer({});
  rig.FromViewer(Bytes(RdpUdpRelay::kMaxDatagram + 1, 1));
  rig.FromPc(0, {});
  rig.FromPc(0, Bytes(RdpUdpRelay::kMaxDatagram + 1, 2));
  EXPECT_TRUE(rig.sockets[0]->sent.empty());
  EXPECT_TRUE(rig.toViewer.empty());
  rig.FromViewer(Bytes(RdpUdpRelay::kMaxDatagram, 3));
  rig.FromPc(0, Bytes(RdpUdpRelay::kMaxDatagram, 4));
  EXPECT_EQ(rig.sockets[0]->sent.size(), 1u);
  EXPECT_EQ(rig.toViewer.size(), 1u);
  EXPECT_EQ(rig.relay->counts().dropped, 4u);
}

TEST(RdpUdpRelay, CountsADatagramTheTrackRefusedAsDropped) {
  Rig rig;
  rig.relay->Start();
  rig.sendOk = false;
  rig.FromPc(0, {1});
  EXPECT_EQ(rig.relay->counts().toViewer, 0u);
  EXPECT_EQ(rig.relay->counts().dropped, 1u);
}

TEST(RdpUdpRelay, CountsADatagramRemoteDesktopHadNoRoomForAsDropped) {
  Rig rig;
  rig.relay->Start();
  rig.sockets[0]->full = true;
  rig.FromViewer({1});
  EXPECT_EQ(rig.relay->counts().toPc, 0u);
  EXPECT_EQ(rig.relay->counts().dropped, 1u);
}

TEST(RdpUdpRelay, ClosesItsSocketWhenItGoes) {
  Rig rig;
  rig.relay->Start();
  auto socket = rig.sockets[0];
  socket->events.datagram({1});
  rig.relay.reset();
  EXPECT_TRUE(socket->closed);
  rig.Run();  // the datagram posted before finds no relay
}
