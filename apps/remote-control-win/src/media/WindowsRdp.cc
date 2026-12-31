#include "media/WindowsRdp.h"

#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>
#include <wtsapi32.h>
#include <sddl.h>
#include <lm.h>

#include <deque>
#include <optional>
#include <thread>
#include <vector>

#include "stream/RdpFrameRate.h"
#include "stream/RdpTunnel.h"

namespace lobe::media {
namespace {

// One thread per connection, waiting on the socket's events and on a wake event that Read, Write and
// Close set, so a write never waits behind a read and Close never waits on a blocked call.
class LoopbackSocket : public stream::RdpSocket {
 public:
  LoopbackSocket(uint16_t port, Events events, std::chrono::milliseconds timeout) : events_(std::move(events)) {
    wake_ = WSACreateEvent();
    thread_ = std::thread([this, port, timeout] { Run(port, timeout); });
  }

  ~LoopbackSocket() override {
    Close();
    WSACloseEvent(wake_);
  }

  void Read() override {
    std::lock_guard<std::mutex> lock(mutex_);
    readWanted_ = true;
    WSASetEvent(wake_);
  }

  void Write(std::vector<uint8_t> bytes) override {
    std::lock_guard<std::mutex> lock(mutex_);
    writes_.push_back(std::move(bytes));
    WSASetEvent(wake_);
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
  void Run(uint16_t port, std::chrono::milliseconds timeout) {
    WSADATA data;
    bool started = WSAStartup(MAKEWORD(2, 2), &data) == 0;
    SOCKET s = started ? socket(AF_INET, SOCK_STREAM, IPPROTO_TCP) : INVALID_SOCKET;
    WSAEVENT net = WSACreateEvent();
    if (s != INVALID_SOCKET) Talk(s, net, port, timeout);
    if (s != INVALID_SOCKET) closesocket(s);
    WSACloseEvent(net);
    if (started) WSACleanup();
    bool stopping;
    {
      std::lock_guard<std::mutex> lock(mutex_);
      stopping = stopping_;
    }
    if (!stopping && events_.ended) events_.ended();
  }

  // Returns when the connection ends or Close asks it to.
  void Talk(SOCKET s, WSAEVENT net, uint16_t port, std::chrono::milliseconds timeout) {
    // RDP is interactive: a key press must not wait for a full segment.
    BOOL noDelay = TRUE;
    setsockopt(s, IPPROTO_TCP, TCP_NODELAY, reinterpret_cast<const char *>(&noDelay), sizeof(noDelay));
    // Also makes the socket non-blocking.
    if (WSAEventSelect(s, net, FD_CONNECT | FD_READ | FD_WRITE | FD_CLOSE) != 0) return;
    sockaddr_in address{};
    address.sin_family = AF_INET;
    address.sin_port = htons(port);
    address.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    if (connect(s, reinterpret_cast<sockaddr *>(&address), sizeof(address)) != 0 && WSAGetLastError() != WSAEWOULDBLOCK) return;
    auto deadline = std::chrono::steady_clock::now() + timeout;
    bool connected = false;
    bool readWanted = false;
    std::deque<std::vector<uint8_t>> writes;
    size_t offset = 0;
    std::vector<uint8_t> buffer(stream::rdp::kMaxChunk);
    for (;;) {
      DWORD wait = WSA_INFINITE;
      if (!connected) {
        auto left = std::chrono::duration_cast<std::chrono::milliseconds>(deadline - std::chrono::steady_clock::now()).count();
        if (left <= 0) return;
        wait = static_cast<DWORD>(left);
      }
      WSAEVENT handles[2] = {net, wake_};
      DWORD woke = WSAWaitForMultipleEvents(2, handles, FALSE, wait, FALSE);
      if (woke == WSA_WAIT_FAILED) return;
      {
        std::lock_guard<std::mutex> lock(mutex_);
        if (stopping_) return;
        WSAResetEvent(wake_);
        readWanted = readWanted || readWanted_;
        readWanted_ = false;
        while (!writes_.empty()) {
          writes.push_back(std::move(writes_.front()));
          writes_.pop_front();
        }
      }
      WSANETWORKEVENTS happened{};
      if (WSAEnumNetworkEvents(s, net, &happened) != 0) return;
      if (!connected) {
        if (!(happened.lNetworkEvents & FD_CONNECT)) continue;
        if (happened.iErrorCode[FD_CONNECT_BIT] != 0) return;
        connected = true;
        if (events_.connected) events_.connected();
      }
      while (!writes.empty()) {
        auto &front = writes.front();
        int sent = send(s, reinterpret_cast<const char *>(front.data() + offset), static_cast<int>(front.size() - offset), 0);
        if (sent == SOCKET_ERROR) {
          // FD_WRITE comes once there is room again.
          if (WSAGetLastError() == WSAEWOULDBLOCK) break;
          return;
        }
        offset += static_cast<size_t>(sent);
        if (offset < front.size()) continue;
        writes.pop_front();
        offset = 0;
        if (events_.written) events_.written(true);
      }
      // A close from Remote Desktop leaves what it sent before readable; recv reports the end.
      if (readWanted) {
        int got = recv(s, reinterpret_cast<char *>(buffer.data()), static_cast<int>(buffer.size()), 0);
        if (got > 0) {
          readWanted = false;
          if (events_.data) events_.data(std::vector<uint8_t>(buffer.begin(), buffer.begin() + got));
        } else if (got == 0 || WSAGetLastError() != WSAEWOULDBLOCK) {
          return;
        }
      }
    }
  }

  Events events_;
  WSAEVENT wake_ = WSA_INVALID_EVENT;
  std::mutex mutex_;
  bool stopping_ = false;
  bool readWanted_ = false;
  std::deque<std::vector<uint8_t>> writes_;
  std::thread thread_;
};

std::optional<DWORD> ReadDword(const wchar_t *key, const wchar_t *name) {
  DWORD value = 0;
  DWORD size = sizeof(value);
  if (RegGetValueW(HKEY_LOCAL_MACHINE, key, name, RRF_RT_REG_DWORD, nullptr, &value, &size) != ERROR_SUCCESS) return std::nullopt;
  return value;
}

}  // namespace

std::unique_ptr<stream::RdpSocket> ConnectLoopback(uint16_t port, stream::RdpSocket::Events events, std::chrono::milliseconds timeout) {
  return std::make_unique<LoopbackSocket>(port, std::move(events), timeout);
}

bool RemoteDesktopEnabled() {
  auto policy = ReadDword(L"SOFTWARE\\Policies\\Microsoft\\Windows NT\\Terminal Services", L"fDenyTSConnections");
  auto local = ReadDword(L"SYSTEM\\CurrentControlSet\\Control\\Terminal Server", L"fDenyTSConnections");
  auto deny = policy ? policy : local;
  return deny && *deny == 0;
}

WindowsRdp::WindowsRdp(void *carryingEvent, void *handBackEvent, std::wstring userSid)
    : carrying_(carryingEvent), handBack_(handBackEvent), userSid_(std::move(userSid)) {}

WindowsRdp::~WindowsRdp() {
  // The probe goes after the queue that uses it.
  hovers_.Shutdown();
  probe_.Close();
}

bool WindowsRdp::Available() { return carrying_ && handBack_ && RemoteDesktopEnabled(); }

std::unique_ptr<stream::RdpSocket> WindowsRdp::Connect(stream::RdpSocket::Events events) {
  return ConnectLoopback(3389, std::move(events));
}

void WindowsRdp::Carrying(bool carrying) {
  // Remote Desktop stopped showing the desktop: nothing is dragged over its picture any more.
  if (!carrying) hovers_.Post([this] { probe_.Close(); });
  if (!carrying_ || !handBack_) return;
  std::lock_guard<std::mutex> lock(mutex_);
  if (carrying) {
    if (tunnels_++ == 0) SetEvent(carrying_);
    return;
  }
  if (tunnels_ == 0 || --tunnels_ > 0) return;
  // The hand-back request first: between the two the service must never see neither, or it would
  // stop this publisher as its session sits disconnected.
  SetEvent(handBack_);
  ResetEvent(carrying_);
}

// The name Remote Desktop signs a user in with. A Windows user linked to a Microsoft account must be
// named MicrosoftAccount\<email>: its local name passes the network check (NLA) but Windows then
// cannot find the user for the desktop sign-in (4625, logon type 10, user "-", 0xc000015b). A local
// user goes by its Windows name.
std::string WindowsRdp::Account() {
  PSID sid = nullptr;
  if (userSid_.empty() || !ConvertStringSidToSidW(userSid_.c_str(), &sid)) return {};
  wchar_t name[256], domain[256];
  DWORD nameSize = 256, domainSize = 256;
  SID_NAME_USE use;
  bool found = LookupAccountSidW(nullptr, sid, name, &nameSize, domain, &domainSize, &use);
  LocalFree(sid);
  if (!found) return {};
  std::wstring account = name;
  USER_INFO_24 *info = nullptr;
  if (NetUserGetInfo(nullptr, name, 24, reinterpret_cast<LPBYTE *>(&info)) == NERR_Success && info) {
    if (info->usri24_internet_identity && info->usri24_internet_principal_name && *info->usri24_internet_principal_name)
      account = std::wstring(L"MicrosoftAccount\\") + info->usri24_internet_principal_name;
    NetApiBufferFree(info);
  }
  int size = WideCharToMultiByte(CP_UTF8, 0, account.c_str(), int(account.size()), nullptr, 0, nullptr, nullptr);
  std::string out(size, '\0');
  WideCharToMultiByte(CP_UTF8, 0, account.c_str(), int(account.size()), out.data(), size, nullptr, nullptr);
  return out;
}

// DWMFRAMEINTERVAL is machine-wide: a 60 this program wrote is marked as ours, so asking for 30 takes
// back only that, never a value an administrator set.
bool WindowsRdp::SetFrameRate(int fps) {
  constexpr const wchar_t *kStations = L"SYSTEM\\CurrentControlSet\\Control\\Terminal Server\\WinStations";
  constexpr const wchar_t *kInterval = L"DWMFRAMEINTERVAL";
  constexpr const wchar_t *kOurs = L"SOFTWARE\\LobeHub\\Remote Control";
  constexpr const wchar_t *kOursName = L"DwmFrameIntervalSet";
  auto value = ReadDword(kStations, kInterval);
  auto marker = ReadDword(kOurs, kOursName);
  auto plan = stream::PlanFrameRate(fps, {value, marker && *marker == 1});
  if (plan.step == stream::FrameIntervalPlan::Step::Write) {
    DWORD interval = stream::kSixtyFpsInterval;
    if (RegSetKeyValueW(HKEY_LOCAL_MACHINE, kStations, kInterval, REG_DWORD, &interval, sizeof(interval)) != ERROR_SUCCESS) return false;
  } else if (plan.step == stream::FrameIntervalPlan::Step::Remove) {
    if (RegDeleteKeyValueW(HKEY_LOCAL_MACHINE, kStations, kInterval) != ERROR_SUCCESS) return false;
  }
  if (plan.ours) {
    DWORD one = 1;
    RegSetKeyValueW(HKEY_LOCAL_MACHINE, kOurs, kOursName, REG_DWORD, &one, sizeof(one));
  } else if (marker) {
    RegDeleteKeyValueW(HKEY_LOCAL_MACHINE, kOurs, kOursName);
  }
  return stream::FrameRateInEffect(fps, ReadDword(kStations, kInterval));
}

bool WindowsRdp::AtConsole() {
  DWORD session = 0;
  return ProcessIdToSessionId(GetCurrentProcessId(), &session) && session == WTSGetActiveConsoleSessionId();
}

}  // namespace lobe::media
