#include <winsock2.h>
#include <ws2tcpip.h>
#include <mstcpip.h>
#include <windows.h>

#include <deque>
#include <mutex>
#include <thread>
#include <vector>

#include "media/WindowsRdp.h"
#include "stream/RdpUdpRelay.h"

#ifndef SIO_UDP_CONNRESET
#define SIO_UDP_CONNRESET _WSAIOW(IOC_VENDOR, 12)
#endif

namespace lobe::media {
namespace {

// One UDP socket connected to 127.0.0.1:port, on a thread of its own that waits on the socket and on
// a wake event Send and Close set. A datagram the kernel refuses (no room) is dropped, as UDP would.
class LoopbackDatagramSocket : public stream::RdpDatagramSocket {
 public:
  LoopbackDatagramSocket(uint16_t port, Events events) : events_(std::move(events)) {
    wake_ = WSACreateEvent();
    thread_ = std::thread([this, port] { Run(port); });
  }

  ~LoopbackDatagramSocket() override {
    Close();
    WSACloseEvent(wake_);
  }

  bool Send(std::vector<uint8_t> datagram) override {
    std::lock_guard<std::mutex> lock(mutex_);
    // Bounded: a viewer sending faster than Remote Desktop reads loses the excess, as on a network.
    if (stopping_ || sends_.size() >= 512) return false;
    sends_.push_back(std::move(datagram));
    WSASetEvent(wake_);
    return true;
  }

  void Close() override {
    {
      std::lock_guard<std::mutex> lock(mutex_);
      stopping_ = true;
      WSASetEvent(wake_);
    }
    if (thread_.joinable() && thread_.get_id() != std::this_thread::get_id()) thread_.join();
  }

 private:
  void Run(uint16_t port) {
    WSADATA data;
    bool started = WSAStartup(MAKEWORD(2, 2), &data) == 0;
    SOCKET s = started ? socket(AF_INET, SOCK_DGRAM, IPPROTO_UDP) : INVALID_SOCKET;
    WSAEVENT net = WSACreateEvent();
    if (s != INVALID_SOCKET) Talk(s, net, port);
    if (s != INVALID_SOCKET) closesocket(s);
    WSACloseEvent(net);
    if (started) WSACleanup();
  }

  void Talk(SOCKET s, WSAEVENT net, uint16_t port) {
    // Without this, an ICMP port-unreachable (Remote Desktop not listening on UDP yet) fails every
    // later recv with WSAECONNRESET.
    BOOL report = FALSE;
    DWORD returned = 0;
    WSAIoctl(s, SIO_UDP_CONNRESET, &report, sizeof(report), nullptr, 0, &returned, nullptr, nullptr);
    int buffer = 1 << 20;
    setsockopt(s, SOL_SOCKET, SO_RCVBUF, reinterpret_cast<const char *>(&buffer), sizeof(buffer));
    setsockopt(s, SOL_SOCKET, SO_SNDBUF, reinterpret_cast<const char *>(&buffer), sizeof(buffer));
    sockaddr_in address{};
    address.sin_family = AF_INET;
    address.sin_port = htons(port);
    address.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    // Connected: recv takes datagrams from 127.0.0.1:port only, and send goes nowhere else.
    if (connect(s, reinterpret_cast<sockaddr *>(&address), sizeof(address)) != 0) return;
    // Also makes the socket non-blocking.
    if (WSAEventSelect(s, net, FD_READ) != 0) return;
    std::vector<uint8_t> incoming(stream::RdpUdpRelay::kMaxDatagram + 1);
    std::deque<std::vector<uint8_t>> sends;
    for (;;) {
      WSAEVENT handles[2] = {net, wake_};
      if (WSAWaitForMultipleEvents(2, handles, FALSE, WSA_INFINITE, FALSE) == WSA_WAIT_FAILED) return;
      {
        std::lock_guard<std::mutex> lock(mutex_);
        if (stopping_) return;
        WSAResetEvent(wake_);
        sends.swap(sends_);
      }
      for (const auto &datagram : sends) send(s, reinterpret_cast<const char *>(datagram.data()), static_cast<int>(datagram.size()), 0);
      sends.clear();
      WSANETWORKEVENTS happened{};
      if (WSAEnumNetworkEvents(s, net, &happened) != 0) return;
      for (;;) {
        int got = recv(s, reinterpret_cast<char *>(incoming.data()), static_cast<int>(incoming.size()), 0);
        if (got == SOCKET_ERROR) {
          int error = WSAGetLastError();
          // Too big for the buffer: not a datagram RDP-UDP sends here; the rest of it is gone.
          if (error == WSAEMSGSIZE || error == WSAECONNRESET) continue;
          break;
        }
        if (got > 0 && events_.datagram) events_.datagram(std::vector<uint8_t>(incoming.begin(), incoming.begin() + got));
      }
    }
  }

  Events events_;
  WSAEVENT wake_ = WSA_INVALID_EVENT;
  std::mutex mutex_;
  bool stopping_ = false;
  std::deque<std::vector<uint8_t>> sends_;
  std::thread thread_;
};

}  // namespace

std::unique_ptr<stream::RdpDatagramSocket> ConnectLoopbackUdp(uint16_t port, stream::RdpDatagramSocket::Events events) {
  return std::make_unique<LoopbackDatagramSocket>(port, std::move(events));
}

std::unique_ptr<stream::RdpDatagramSocket> WindowsRdp::ConnectUdp(stream::RdpDatagramSocket::Events events) {
  return ConnectLoopbackUdp(3389, std::move(events));
}

}  // namespace lobe::media
