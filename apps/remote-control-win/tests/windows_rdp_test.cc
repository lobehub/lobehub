#include <gtest/gtest.h>

#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>
#include <sddl.h>

#include <chrono>
#include <condition_variable>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

#include "media/WindowsRdp.h"

using namespace std::chrono_literals;
using namespace lobe;

namespace {

// What a socket reported, in order, for the test thread to wait on.
struct Recorder {
  std::mutex mutex;
  std::condition_variable changed;
  bool connected = false;
  bool ended = false;
  std::string data;
  int written = 0;

  stream::RdpSocket::Events Events() {
    stream::RdpSocket::Events events;
    events.connected = [this] { Change([&] { connected = true; }); };
    events.data = [this](std::vector<uint8_t> bytes) { Change([&] { data.append(bytes.begin(), bytes.end()); }); };
    events.written = [this](bool ok) { Change([&] { written += ok ? 1 : 0; }); };
    events.ended = [this] { Change([&] { ended = true; }); };
    return events;
  }
  template <typename F> void Change(F f) {
    std::lock_guard<std::mutex> lock(mutex);
    f();
    changed.notify_all();
  }
  template <typename P> bool WaitFor(P predicate, std::chrono::milliseconds limit = 10s) {
    std::unique_lock<std::mutex> lock(mutex);
    return changed.wait_for(lock, limit, predicate);
  }
};

// A listener on an ephemeral loopback port, standing in for Remote Desktop.
struct Listener {
  SOCKET socket = INVALID_SOCKET;
  uint16_t port = 0;
  Listener() {
    WSADATA data;
    WSAStartup(MAKEWORD(2, 2), &data);
    socket = ::socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
    sockaddr_in address{};
    address.sin_family = AF_INET;
    address.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    bind(socket, reinterpret_cast<sockaddr *>(&address), sizeof(address));
    int size = sizeof(address);
    getsockname(socket, reinterpret_cast<sockaddr *>(&address), &size);
    port = ntohs(address.sin_port);
  }
  ~Listener() {
    if (socket != INVALID_SOCKET) closesocket(socket);
    WSACleanup();
  }
};

std::string ReceiveSome(SOCKET s) {
  char buffer[256];
  int got = recv(s, buffer, sizeof(buffer), 0);
  return got > 0 ? std::string(buffer, got) : std::string();
}

}  // namespace

TEST(WindowsRdp, CarriesBytesBothWaysAndEndsWhenRemoteDesktopHangsUp) {
  Listener listener;
  ASSERT_EQ(listen(listener.socket, 1), 0);
  Recorder recorder;
  auto socket = media::ConnectLoopback(listener.port, recorder.Events());
  SOCKET server = accept(listener.socket, nullptr, nullptr);
  ASSERT_NE(server, INVALID_SOCKET);
  ASSERT_TRUE(recorder.WaitFor([&] { return recorder.connected; }));

  // Nothing is read until asked for: the PC runs no further ahead than the viewer's window.
  send(server, "hello", 5, 0);
  std::this_thread::sleep_for(100ms);
  EXPECT_TRUE(recorder.data.empty());
  socket->Read();
  ASSERT_TRUE(recorder.WaitFor([&] { return recorder.data == "hello"; }));

  socket->Write(std::vector<uint8_t>{'w', 'o', 'r', 'l', 'd'});
  ASSERT_TRUE(recorder.WaitFor([&] { return recorder.written == 1; }));
  EXPECT_EQ(ReceiveSome(server), "world");

  // What Remote Desktop sent before hanging up still arrives, then the end.
  send(server, "bye", 3, 0);
  closesocket(server);
  socket->Read();
  ASSERT_TRUE(recorder.WaitFor([&] { return recorder.data == "hellobye"; }));
  socket->Read();
  ASSERT_TRUE(recorder.WaitFor([&] { return recorder.ended; }));
  socket->Close();
}

TEST(WindowsRdp, EndsWhenNothingListens) {
  Listener listener;  // bound, never listening: the connection is refused
  Recorder recorder;
  auto socket = media::ConnectLoopback(listener.port, recorder.Events());
  ASSERT_TRUE(recorder.WaitFor([&] { return recorder.ended; }));
  EXPECT_FALSE(recorder.connected);
  socket->Close();
}

TEST(WindowsRdp, ClosesPromptlyAndReportsNothingAfter) {
  Listener listener;
  ASSERT_EQ(listen(listener.socket, 1), 0);
  Recorder recorder;
  auto socket = media::ConnectLoopback(listener.port, recorder.Events());
  SOCKET server = accept(listener.socket, nullptr, nullptr);
  ASSERT_TRUE(recorder.WaitFor([&] { return recorder.connected; }));
  socket->Read();
  auto started = std::chrono::steady_clock::now();
  socket->Close();
  EXPECT_LT(std::chrono::steady_clock::now() - started, 1s);
  EXPECT_FALSE(recorder.ended);
  // The PC's side sees the connection go.
  EXPECT_EQ(ReceiveSome(server), "");
  closesocket(server);
}

namespace {

// A UDP socket on 127.0.0.1 standing in for Remote Desktop's RDP-UDP port.
struct UdpPeer {
  SOCKET socket = INVALID_SOCKET;
  uint16_t port = 0;
  UdpPeer() {
    WSADATA data;
    WSAStartup(MAKEWORD(2, 2), &data);
    socket = ::socket(AF_INET, SOCK_DGRAM, IPPROTO_UDP);
    sockaddr_in address{};
    address.sin_family = AF_INET;
    address.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    bind(socket, reinterpret_cast<sockaddr *>(&address), sizeof(address));
    int size = sizeof(address);
    getsockname(socket, reinterpret_cast<sockaddr *>(&address), &size);
    port = ntohs(address.sin_port);
    DWORD timeout = 3000;
    setsockopt(socket, SOL_SOCKET, SO_RCVTIMEO, reinterpret_cast<const char *>(&timeout), sizeof(timeout));
  }
  ~UdpPeer() {
    closesocket(socket);
    WSACleanup();
  }
};

}  // namespace

TEST(WindowsRdp, CarriesDatagramsWithRemoteDesktopsUdpPortAndNoOneElse) {
  UdpPeer rdp;
  std::mutex mutex;
  std::condition_variable changed;
  std::vector<std::string> received;
  stream::RdpDatagramSocket::Events events;
  events.datagram = [&](std::vector<uint8_t> datagram) {
    std::lock_guard<std::mutex> lock(mutex);
    received.emplace_back(datagram.begin(), datagram.end());
    changed.notify_all();
  };
  auto socket = media::ConnectLoopbackUdp(rdp.port, events);
  socket->Send(std::vector<uint8_t>{'s', 'y', 'n'});
  char buffer[2048];
  sockaddr_in from{};
  int fromSize = sizeof(from);
  int got = recvfrom(rdp.socket, buffer, sizeof(buffer), 0, reinterpret_cast<sockaddr *>(&from), &fromSize);
  ASSERT_EQ(std::string(buffer, got > 0 ? got : 0), "syn");
  EXPECT_EQ(ntohl(from.sin_addr.s_addr), INADDR_LOOPBACK);

  // Anything else sending to the relay's port is not Remote Desktop: it never reaches the viewer.
  UdpPeer stranger;
  sendto(stranger.socket, "spoof", 5, 0, reinterpret_cast<sockaddr *>(&from), fromSize);
  sendto(rdp.socket, "syn-ack", 7, 0, reinterpret_cast<sockaddr *>(&from), fromSize);
  {
    std::unique_lock<std::mutex> lock(mutex);
    ASSERT_TRUE(changed.wait_for(lock, 3s, [&] { return !received.empty(); }));
  }
  std::this_thread::sleep_for(200ms);
  {
    std::lock_guard<std::mutex> lock(mutex);
    EXPECT_EQ(received, std::vector<std::string>{"syn-ack"});
  }
  auto started = std::chrono::steady_clock::now();
  socket->Close();
  EXPECT_LT(std::chrono::steady_clock::now() - started, 1s);
}

TEST(WindowsRdp, KeepsGoingWhileNothingListensOnUdpYet) {
  UdpPeer rdp;
  uint16_t port = rdp.port;
  closesocket(rdp.socket);  // port unreachable: Windows reports it on the next recv
  rdp.socket = INVALID_SOCKET;
  stream::RdpDatagramSocket::Events events;
  std::atomic<int> count{0};
  events.datagram = [&](std::vector<uint8_t>) { count++; };
  auto socket = media::ConnectLoopbackUdp(port, events);
  socket->Send(std::vector<uint8_t>{1});
  std::this_thread::sleep_for(200ms);
  socket->Send(std::vector<uint8_t>{2});
  std::this_thread::sleep_for(200ms);
  socket->Close();
  EXPECT_EQ(count.load(), 0);
}

TEST(WindowsRdp, OffersNothingWithoutTheServicesEvents) {
  media::WindowsRdp rdp(nullptr, nullptr, L"");
  EXPECT_FALSE(rdp.Available());
  // Harmless without them.
  rdp.Carrying(true);
  rdp.Carrying(false);
}

TEST(WindowsRdp, AsksForTheSessionBackOnlyOnceTheLastTunnelEnds) {
  HANDLE carrying = CreateEventW(nullptr, TRUE, FALSE, nullptr);
  HANDLE handBack = CreateEventW(nullptr, FALSE, FALSE, nullptr);
  media::WindowsRdp rdp(carrying, handBack, L"");
  rdp.Carrying(true);
  rdp.Carrying(true);
  EXPECT_EQ(WaitForSingleObject(carrying, 0), WAIT_OBJECT_0);
  rdp.Carrying(false);
  EXPECT_EQ(WaitForSingleObject(carrying, 0), WAIT_OBJECT_0);
  EXPECT_EQ(WaitForSingleObject(handBack, 0), WAIT_TIMEOUT);
  rdp.Carrying(false);
  EXPECT_EQ(WaitForSingleObject(carrying, 0), WAIT_TIMEOUT);
  EXPECT_EQ(WaitForSingleObject(handBack, 0), WAIT_OBJECT_0);
  // An extra end does not ask again.
  rdp.Carrying(false);
  EXPECT_EQ(WaitForSingleObject(handBack, 0), WAIT_TIMEOUT);
  CloseHandle(carrying);
  CloseHandle(handBack);
}

// The user running the tests: the name Remote Desktop takes for them, never empty.
TEST(WindowsRdp, NamesTheAccountRemoteDesktopSignsTheUserInWith) {
  HANDLE token = nullptr;
  ASSERT_TRUE(OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &token));
  std::vector<uint8_t> buffer(256);
  DWORD size = 0;
  ASSERT_TRUE(GetTokenInformation(token, TokenUser, buffer.data(), DWORD(buffer.size()), &size));
  CloseHandle(token);
  wchar_t *text = nullptr;
  ASSERT_TRUE(ConvertSidToStringSidW(reinterpret_cast<TOKEN_USER *>(buffer.data())->User.Sid, &text));
  std::wstring sid = text;
  LocalFree(text);

  wchar_t name[256];
  DWORD size2 = 256;
  ASSERT_TRUE(GetUserNameW(name, &size2));
  std::string local(name, name + wcslen(name));  // ASCII in the test account
  std::string account = media::WindowsRdp(nullptr, nullptr, sid).Account();
  // A Microsoft account goes by MicrosoftAccount\<email>, a local user by its Windows name.
  if (account.rfind("MicrosoftAccount\\", 0) == 0) {
    EXPECT_NE(account.find('@'), std::string::npos);
  } else {
    EXPECT_EQ(account, local);
  }
  EXPECT_EQ(media::WindowsRdp(nullptr, nullptr, L"S-1-5-21-1-2-3-99999").Account(), "");
  EXPECT_EQ(media::WindowsRdp(nullptr, nullptr, L"").Account(), "");
}

TEST(WindowsRdp, DropsIntoTheRemoteDesktopSessionATunnelSignedIn) {
  using media::RdpSessionFacts;
  // Session 0, the console (disconnected by the RDP sign-in of another account) and the tunnel's.
  std::vector<RdpSessionFacts> sessions = {{0, false, 0, false}, {1, false, 0, false}, {3, true, 2, true}};
  EXPECT_EQ(media::PickDropSession(sessions), 3u);
  // One from elsewhere as well (a server's other user): the tunnel's, from loopback, wins.
  sessions.push_back({2, true, 2, false});
  EXPECT_EQ(media::PickDropSession(sessions), 3u);
  // The client reports its own address, which may be anything: the only Remote Desktop session then.
  EXPECT_EQ(media::PickDropSession({{1, true, 0, false}, {4, true, 2, false}}), 4u);
  // Two such and neither from here is no telling which; the console is never one.
  EXPECT_EQ(media::PickDropSession({{4, true, 2, false}, {5, true, 2, false}}), std::nullopt);
  EXPECT_EQ(media::PickDropSession({{1, true, 0, false}}), std::nullopt);
  // Disconnected ones are no screen to drop on.
  EXPECT_EQ(media::PickDropSession({{4, false, 2, true}}), std::nullopt);
}

TEST(WindowsRdp, TellsAClientOnThisPcFromOneElsewhere) {
  uint8_t v4[20] = {0, 0, 127, 0, 0, 1};
  EXPECT_TRUE(media::IsLoopbackClient(AF_INET, v4));
  uint8_t lan[20] = {0, 0, 10, 0, 0, 189};
  EXPECT_FALSE(media::IsLoopbackClient(AF_INET, lan));
  uint8_t v6[20] = {};
  v6[15] = 1;
  EXPECT_TRUE(media::IsLoopbackClient(AF_INET6, v6));
  v6[0] = 0xfe;
  EXPECT_FALSE(media::IsLoopbackClient(AF_INET6, v6));
  EXPECT_FALSE(media::IsLoopbackClient(0, v4));
}
