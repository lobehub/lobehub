#include <gtest/gtest.h>

#include <deque>
#include <functional>
#include <memory>
#include <optional>
#include <vector>

#include "stream/RdpTunnel.h"

using namespace lobe::stream;

namespace {

using Bytes = std::vector<uint8_t>;

Bytes Packet(uint8_t op, uint32_t id = 1, Bytes data = {}) {
  Bytes out = {op, uint8_t(id >> 24), uint8_t(id >> 16), uint8_t(id >> 8), uint8_t(id)};
  out.insert(out.end(), data.begin(), data.end());
  return out;
}

// What the tunnel asked of a socket, kept by the test after the tunnel let go of the socket, and
// the events the test fires on its behalf.
struct SocketState {
  RdpSocket::Events events;
  int reads = 0;
  std::vector<Bytes> writes;
  bool closed = false;
};

struct FakeSocket : RdpSocket {
  std::shared_ptr<SocketState> state;
  void Read() override { state->reads++; }
  void Write(Bytes bytes) override { state->writes.push_back(std::move(bytes)); }
  void Close() override { state->closed = true; }
};

struct Harness {
  std::vector<Bytes> frames;
  std::vector<bool> switched;
  std::vector<std::shared_ptr<SocketState>> sockets;
  bool allowed = true;
  bool channelOpen = true;
  // Socket events reach the tunnel through the session queue, never inside the call that caused them.
  std::deque<std::function<void()>> queue;
  std::unique_ptr<RdpTunnel> tunnel;

  Harness() {
    RdpTunnel::Deps deps;
    deps.send = [this](const Bytes &frame) {
      frames.push_back(frame);
      return true;
    };
    deps.channelOpen = [this] { return channelOpen; };
    deps.allowed = [this] { return allowed; };
    deps.onSwitch = [this](bool rdp) { switched.push_back(rdp); };
    deps.connect = [this](RdpSocket::Events events) {
      auto socket = std::make_unique<FakeSocket>();
      socket->state = std::make_shared<SocketState>();
      socket->state->events = std::move(events);
      sockets.push_back(socket->state);
      return socket;
    };
    deps.post = [this](std::function<void()> work) { queue.push_back(std::move(work)); };
    tunnel = std::make_unique<RdpTunnel>(std::move(deps));
  }

  void Receive(const Bytes &frame) { tunnel->OnMessage(frame.data(), frame.size(), true); }
  void Drain() {
    while (!queue.empty()) {
      auto work = std::move(queue.front());
      queue.pop_front();
      work();
    }
  }
  SocketState &Socket() { return *sockets.back(); }
  void Connect() {
    Socket().events.connected();
    Drain();
  }
  // OPEN for `id`, connected, and what it sent so far forgotten.
  void Ready(uint32_t id = 1) {
    Receive(Packet(rdp::kOpen, id));
    Connect();
    ASSERT_EQ(frames, std::vector<Bytes>{Packet(rdp::kReady, id)});
    frames.clear();
  }
};

}  // namespace

TEST(RdpTunnel, KeepsLimitedRelaySessionsOnTheStandardStream) {
  EXPECT_TRUE(PermitsRdp(Link::Lan, 8, 100));
  EXPECT_TRUE(PermitsRdp(Link::Direct, 8, 100));
  EXPECT_FALSE(PermitsRdp(Link::Relay, 8, 100));
  EXPECT_FALSE(PermitsRdp(Link::Relay, std::nullopt, 100));
  EXPECT_FALSE(PermitsRdp(std::nullopt, 8, std::nullopt));
  EXPECT_TRUE(PermitsRdp(Link::Relay, std::nullopt, std::nullopt));
}

TEST(RdpTunnel, NeverDialsBeforeConsentOrForAViewerSuppliedDestination) {
  Harness h;
  h.allowed = false;
  h.Receive(Packet(rdp::kOpen));
  EXPECT_EQ(h.frames, std::vector<Bytes>{Packet(rdp::kClose)});
  h.allowed = true;
  h.Receive(Packet(rdp::kOpen, 2, Bytes{'a', ':', '1'}));
  h.Receive(Packet(rdp::kData, 2, Bytes{1}));
  // Text and short frames name no attempt.
  h.tunnel->OnMessage(Packet(rdp::kOpen, 2).data(), 5, false);
  h.Receive(Bytes{rdp::kOpen, 0, 0});
  EXPECT_TRUE(h.sockets.empty());
  h.Receive(Packet(rdp::kOpen, 2));
  ASSERT_EQ(h.sockets.size(), 1u);
  // Consent withdrawn while connecting: the socket goes, the desktop stays on the stream.
  h.allowed = false;
  h.Connect();
  EXPECT_TRUE(h.Socket().closed);
  EXPECT_TRUE(h.switched.empty());
  EXPECT_EQ(h.frames.back(), Packet(rdp::kClose, 2));
}

TEST(RdpTunnel, SaysReadyOnlyOnceRemoteDesktopAnswered) {
  Harness h;
  h.Receive(Packet(rdp::kOpen, 7));
  ASSERT_EQ(h.sockets.size(), 1u);
  EXPECT_TRUE(h.frames.empty());
  EXPECT_EQ(h.Socket().reads, 0);
  EXPECT_FALSE(h.tunnel->Streaming());
  h.Connect();
  EXPECT_EQ(h.frames, std::vector<Bytes>{Packet(rdp::kReady, 7)});
  EXPECT_EQ(h.switched, std::vector<bool>{true});
  EXPECT_EQ(h.Socket().reads, 1);
  EXPECT_TRUE(h.tunnel->Streaming());
  // The same OPEN again is a repeat, not a second attempt.
  h.Receive(Packet(rdp::kOpen, 7));
  EXPECT_EQ(h.sockets.size(), 1u);
  EXPECT_EQ(h.frames.size(), 1u);
}

TEST(RdpTunnel, RefusesASecondAttemptWhileOneIsActive) {
  Harness h;
  h.Ready(1);
  h.Receive(Packet(rdp::kOpen, 2));
  EXPECT_EQ(h.frames, std::vector<Bytes>{Packet(rdp::kClose, 2)});
  EXPECT_EQ(h.sockets.size(), 1u);
  EXPECT_FALSE(h.Socket().closed);
  // Frames for an attempt that is not the active one are dropped.
  h.Receive(Packet(rdp::kData, 2, Bytes{1}));
  h.Receive(Packet(rdp::kClose, 2));
  EXPECT_TRUE(h.Socket().writes.empty());
  EXPECT_FALSE(h.Socket().closed);
}

TEST(RdpTunnel, AcknowledgesAViewerChunkOnlyOnceTheSocketTookIt) {
  Harness h;
  h.Ready();
  Bytes data = {255, 0, 192, 3};
  h.Receive(Packet(rdp::kData, 1, data));
  ASSERT_EQ(h.Socket().writes, std::vector<Bytes>{data});
  EXPECT_TRUE(h.frames.empty());
  h.Socket().events.written(true);
  EXPECT_TRUE(h.frames.empty());
  h.Drain();
  EXPECT_EQ(h.frames, std::vector<Bytes>{Packet(rdp::kAck)});
}

TEST(RdpTunnel, StopsAViewerThatSendsMoreThanTheWindow) {
  Harness h;
  h.Ready();
  for (int i = 0; i < rdp::kWindow; i++) h.Receive(Packet(rdp::kData, 1, Bytes{uint8_t(i)}));
  EXPECT_EQ(h.Socket().writes.size(), size_t(rdp::kWindow));
  EXPECT_TRUE(h.frames.empty());
  h.Receive(Packet(rdp::kData, 1, Bytes{99}));
  EXPECT_TRUE(h.Socket().closed);
  EXPECT_EQ(h.frames, std::vector<Bytes>{Packet(rdp::kClose)});
  EXPECT_EQ(h.switched, (std::vector<bool>{true, false}));
}

TEST(RdpTunnel, HoldsBackThePcUntilTheViewerAcknowledges) {
  Harness h;
  h.Ready();
  for (int i = 0; i < rdp::kWindow; i++) {
    ASSERT_EQ(h.Socket().reads, i + 1);
    h.Socket().events.data(Bytes{uint8_t(i)});
    h.Drain();
  }
  ASSERT_EQ(h.frames.size(), size_t(rdp::kWindow));
  EXPECT_EQ(h.frames[0], Packet(rdp::kData, 1, Bytes{0}));
  EXPECT_EQ(h.frames.back(), Packet(rdp::kData, 1, Bytes{uint8_t(rdp::kWindow - 1)}));
  // The window is full: no further read until credit comes back.
  EXPECT_EQ(h.Socket().reads, rdp::kWindow);
  h.Receive(Packet(rdp::kAck));
  EXPECT_EQ(h.Socket().reads, rdp::kWindow + 1);
  // An ACK with nothing outstanding beyond what was credited is out of protocol only past zero.
  for (int i = 0; i < rdp::kWindow - 1; i++) h.Receive(Packet(rdp::kAck));
  EXPECT_FALSE(h.Socket().closed);
  h.Receive(Packet(rdp::kAck));
  EXPECT_TRUE(h.Socket().closed);
  EXPECT_EQ(h.frames.back(), Packet(rdp::kClose));
}

TEST(RdpTunnel, EndsAnAttemptOnAFrameOutOfProtocol) {
  const std::vector<Bytes> bad = {
      Packet(rdp::kData, 1, Bytes(rdp::kMaxChunk + 1, 42)),  // oversize
      Packet(rdp::kData, 1),                                  // empty chunk
      Packet(rdp::kAck, 1, Bytes{1}),                         // ACK with a payload
      Packet(rdp::kReady, 1),                                 // the PC's opcode
      Packet(9, 1),                                           // no such opcode
      Packet(rdp::kOpen, 1, Bytes{'h', 'o', 's', 't'}),       // OPEN naming a destination
  };
  for (const auto &frame : bad) {
    Harness h;
    h.Ready();
    h.Receive(frame);
    EXPECT_TRUE(h.Socket().closed) << int(frame[0]);
    EXPECT_EQ(h.frames, std::vector<Bytes>{Packet(rdp::kClose)}) << int(frame[0]);
    EXPECT_EQ(h.switched, (std::vector<bool>{true, false}));
  }
  // The largest chunk is fine.
  Harness h;
  h.Ready();
  h.Receive(Packet(rdp::kData, 1, Bytes(rdp::kMaxChunk, 42)));
  EXPECT_FALSE(h.Socket().closed);
}

TEST(RdpTunnel, EndsWhenTheViewerSendsBeforeReady) {
  Harness h;
  h.Receive(Packet(rdp::kOpen));
  h.Receive(Packet(rdp::kData, 1, Bytes{1}));
  EXPECT_TRUE(h.Socket().closed);
  EXPECT_EQ(h.frames, std::vector<Bytes>{Packet(rdp::kClose)});
  // A connect that lands after the end changes nothing.
  h.Socket().events.connected();
  h.Drain();
  EXPECT_EQ(h.frames.size(), 1u);
  EXPECT_TRUE(h.switched.empty());
}

TEST(RdpTunnel, EndsOnceAccessIsWithdrawn) {
  Harness h;
  h.Ready();
  h.allowed = false;
  h.Receive(Packet(rdp::kAck));
  EXPECT_TRUE(h.Socket().closed);
  EXPECT_EQ(h.frames, std::vector<Bytes>{Packet(rdp::kClose)});
  EXPECT_EQ(h.switched, (std::vector<bool>{true, false}));
}

TEST(RdpTunnel, TellsTheViewerWhenRemoteDesktopRefuses) {
  Harness h;
  h.Receive(Packet(rdp::kOpen));
  h.Socket().events.ended();
  h.Drain();
  EXPECT_EQ(h.frames, std::vector<Bytes>{Packet(rdp::kClose)});
  EXPECT_TRUE(h.switched.empty());
  // The next OPEN is a fresh attempt.
  h.Receive(Packet(rdp::kOpen, 2));
  EXPECT_EQ(h.sockets.size(), 2u);
}

TEST(RdpTunnel, ResumesTheStreamWhenRemoteDesktopOrTheViewerHangsUp) {
  Harness h;
  h.Ready();
  h.Socket().events.ended();
  h.Drain();
  EXPECT_TRUE(h.Socket().closed);
  EXPECT_EQ(h.frames, std::vector<Bytes>{Packet(rdp::kClose)});
  EXPECT_EQ(h.switched, (std::vector<bool>{true, false}));
  EXPECT_FALSE(h.tunnel->Streaming());

  Harness viewer;
  viewer.Ready();
  viewer.Receive(Packet(rdp::kClose));
  EXPECT_TRUE(viewer.Socket().closed);
  EXPECT_EQ(viewer.switched, (std::vector<bool>{true, false}));
}

TEST(RdpTunnel, ClosesTheSocketWithTheChannel) {
  Harness h;
  h.Ready();
  h.channelOpen = false;
  h.tunnel->OnChannelClosed();
  EXPECT_TRUE(h.Socket().closed);
  EXPECT_TRUE(h.frames.empty());
  EXPECT_EQ(h.switched, (std::vector<bool>{true, false}));
  // Nothing is taken after it, and late socket events are dropped.
  h.channelOpen = true;
  h.Socket().events.data(Bytes{1});
  h.Drain();
  h.Receive(Packet(rdp::kOpen, 3));
  EXPECT_TRUE(h.frames.empty());
  EXPECT_EQ(h.sockets.size(), 1u);
}

TEST(RdpTunnel, DropsSocketEventsThatArriveAfterTheTunnelIsGone) {
  Harness h;
  h.Ready();
  h.Socket().events.data(Bytes{1});
  h.tunnel.reset();
  h.Drain();
  EXPECT_TRUE(h.frames.empty() || h.frames.back() == Packet(rdp::kClose));
}

TEST(RdpTunnel, SendsAFailedWriteAsTheEndOfTheAttempt) {
  Harness h;
  h.Ready();
  h.Receive(Packet(rdp::kData, 1, Bytes{1}));
  h.Socket().events.written(false);
  h.Drain();
  EXPECT_TRUE(h.Socket().closed);
  EXPECT_EQ(h.frames, std::vector<Bytes>{Packet(rdp::kClose)});
}
