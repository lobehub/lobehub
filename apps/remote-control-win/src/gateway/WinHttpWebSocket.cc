#include <windows.h>
#include <winhttp.h>

#include <atomic>
#include <mutex>
#include <thread>
#include <vector>

#include "Trace.h"
#include "gateway/WebSocket.h"

namespace lobe::gateway {
namespace {

std::wstring Wide(const std::string &text) {
  if (text.empty()) return {};
  int size = MultiByteToWideChar(CP_UTF8, 0, text.data(), static_cast<int>(text.size()), nullptr, 0);
  std::wstring out(size, L'\0');
  MultiByteToWideChar(CP_UTF8, 0, text.data(), static_cast<int>(text.size()), out.data(), size);
  return out;
}

class WinHttpWebSocket : public WebSocket {
 public:
  WinHttpWebSocket(std::wstring userAgent, std::optional<NamedProxy> proxy, std::string url, Events events)
      : userAgent_(std::move(userAgent)), proxy_(std::move(proxy)), url_(std::move(url)), events_(std::move(events)) {
    thread_ = std::thread([this] { Run(); });
  }

  ~WinHttpWebSocket() override { Close(); }

  void Send(const std::string &text) override {
    std::lock_guard<std::mutex> lock(sendMutex_);
    HINTERNET socket = socket_.load();
    if (!socket || closing_) return;
    WinHttpWebSocketSend(socket, WINHTTP_WEB_SOCKET_UTF8_MESSAGE_BUFFER_TYPE, const_cast<char *>(text.data()),
                         static_cast<DWORD>(text.size()));
  }

  void Close() override {
    {
      // Not while a send is using the socket handle; a blocked receive is what closing aborts.
      std::lock_guard<std::mutex> sendLock(sendMutex_);
      std::lock_guard<std::mutex> lock(handleMutex_);
      if (closing_.exchange(true)) {
        // Already closing: just wait for the thread below.
      } else {
        // Closing the handles aborts whatever WinHTTP call the thread is blocked in.
        for (HINTERNET *handle : {&socketHandle_, &request_, &connection_, &session_}) {
          if (*handle) WinHttpCloseHandle(*handle);
          *handle = nullptr;
        }
        socket_ = nullptr;
      }
    }
    if (thread_.joinable() && thread_.get_id() != std::this_thread::get_id()) thread_.join();
  }

 private:
  void Run() {
    if (!Open()) {
      Finish(std::string());
      return;
    }
    if (events_.opened && !closing_) events_.opened();
    std::vector<char> buffer(64 * 1024);
    std::string message;
    for (;;) {
      HINTERNET socket = socket_.load();
      if (!socket) return;
      DWORD read = 0;
      WINHTTP_WEB_SOCKET_BUFFER_TYPE type{};
      DWORD error = WinHttpWebSocketReceive(socket, buffer.data(), static_cast<DWORD>(buffer.size()), &read, &type);
      if (error != NO_ERROR) {
        Finish(std::string());
        return;
      }
      if (type == WINHTTP_WEB_SOCKET_CLOSE_BUFFER_TYPE) {
        USHORT status = 0;
        char reason[WINHTTP_WEB_SOCKET_MAX_CLOSE_REASON_LENGTH] = {};
        DWORD reasonLength = 0;
        WinHttpWebSocketQueryCloseStatus(socket, &status, reason, sizeof(reason), &reasonLength);
        Finish(std::string(reason, reasonLength));
        return;
      }
      message.append(buffer.data(), read);
      if (message.size() > 16 * 1024 * 1024) {
        Finish(std::string());
        return;
      }
      if (type == WINHTTP_WEB_SOCKET_UTF8_MESSAGE_BUFFER_TYPE || type == WINHTTP_WEB_SOCKET_BINARY_MESSAGE_BUFFER_TYPE) {
        if (events_.message && !closing_) events_.message(std::move(message));
        message.clear();
      }
    }
  }

  // Logs which WinHTTP step failed and why (LOBEHUB_WIN_STREAM_TRACE), then fails.
  static bool Fail(const char *step) {
    lobe::Trace("websocket: %s failed (%lu)", step, GetLastError());
    return false;
  }

  bool Open() {
    // WinHttpCrackUrl knows only http and https; the upgrade makes it a WebSocket either way.
    std::wstring url = Wide(url_);
    if (url.rfind(L"wss://", 0) == 0) url.replace(0, 3, L"https");
    else if (url.rfind(L"ws://", 0) == 0) url.replace(0, 2, L"http");
    URL_COMPONENTS parts{};
    parts.dwStructSize = sizeof(parts);
    parts.dwSchemeLength = parts.dwHostNameLength = parts.dwUrlPathLength = parts.dwExtraInfoLength = static_cast<DWORD>(-1);
    if (!WinHttpCrackUrl(url.c_str(), 0, 0, &parts)) return Fail("WinHttpCrackUrl");
    std::wstring scheme(parts.lpszScheme, parts.dwSchemeLength);
    bool secure = scheme == L"wss" || scheme == L"https";
    std::wstring host(parts.lpszHostName, parts.dwHostNameLength);
    std::wstring path(parts.lpszUrlPath, parts.dwUrlPathLength);
    if (parts.lpszExtraInfo) path.append(parts.lpszExtraInfo, parts.dwExtraInfoLength);
    INTERNET_PORT port = parts.nPort;
    HINTERNET request = nullptr;
    {
      std::lock_guard<std::mutex> lock(handleMutex_);
      if (closing_) return false;
      std::wstring proxyServer = proxy_ ? Wide(proxy_->server) : std::wstring();
      session_ = proxy_ ? WinHttpOpen(userAgent_.c_str(), WINHTTP_ACCESS_TYPE_NAMED_PROXY, proxyServer.c_str(), L"<local>", 0)
                        : WinHttpOpen(userAgent_.c_str(), WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY, WINHTTP_NO_PROXY_NAME,
                                      WINHTTP_NO_PROXY_BYPASS, 0);
      if (!session_) return Fail("WinHttpOpen");
      // The caller's watchdog bounds the whole open; a received message may take any time.
      WinHttpSetTimeouts(session_, 15000, 15000, 15000, 0);
      connection_ = WinHttpConnect(session_, host.c_str(), port, 0);
      if (!connection_) return Fail("WinHttpConnect");
      request_ = WinHttpOpenRequest(connection_, L"GET", path.c_str(), nullptr, WINHTTP_NO_REFERER,
                                    WINHTTP_DEFAULT_ACCEPT_TYPES, secure ? WINHTTP_FLAG_SECURE : 0);
      if (!request_) return Fail("WinHttpOpenRequest");
      if (!WinHttpSetOption(request_, WINHTTP_OPTION_UPGRADE_TO_WEB_SOCKET, nullptr, 0)) return Fail("upgrade option");
      if (proxy_ && !proxy_->username.empty()) {
        std::wstring user = Wide(proxy_->username), password = Wide(proxy_->password);
        WinHttpSetOption(request_, WINHTTP_OPTION_PROXY_USERNAME, user.data(), static_cast<DWORD>(user.size()));
        WinHttpSetOption(request_, WINHTTP_OPTION_PROXY_PASSWORD, password.data(), static_cast<DWORD>(password.size()));
      }
      request = request_;
    }
    // Unlocked: Close() closes the handle under us to abort these, and they then fail.
    if (!WinHttpSendRequest(request, WINHTTP_NO_ADDITIONAL_HEADERS, 0, nullptr, 0, 0, 0)) return Fail("WinHttpSendRequest");
    if (!WinHttpReceiveResponse(request, nullptr)) return Fail("WinHttpReceiveResponse");
    std::lock_guard<std::mutex> lock(handleMutex_);
    if (closing_) return false;
    DWORD status = 0;
    DWORD size = sizeof(status);
    WinHttpQueryHeaders(request_, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER, WINHTTP_HEADER_NAME_BY_INDEX,
                        &status, &size, WINHTTP_NO_HEADER_INDEX);
    if (status != 101) {
      lobe::Trace("websocket: upgrade answered %lu", status);
      return false;
    }
    socketHandle_ = WinHttpWebSocketCompleteUpgrade(request_, 0);
    if (!socketHandle_) return Fail("WinHttpWebSocketCompleteUpgrade");
    WinHttpCloseHandle(request_);
    request_ = nullptr;
    socket_ = socketHandle_;
    return true;
  }

  void Finish(std::string reason) {
    if (closing_) return;
    if (events_.closed) events_.closed(std::move(reason));
  }

  std::wstring userAgent_;
  std::optional<NamedProxy> proxy_;
  std::string url_;
  Events events_;
  std::mutex handleMutex_;
  std::mutex sendMutex_;
  std::atomic<bool> closing_{false};
  HINTERNET session_ = nullptr;
  HINTERNET connection_ = nullptr;
  HINTERNET request_ = nullptr;
  HINTERNET socketHandle_ = nullptr;
  std::atomic<HINTERNET> socket_{nullptr};
  std::thread thread_;
};

}  // namespace

WebSocketFactory WinHttpWebSockets(std::wstring userAgent, std::string proxy) {
  auto named = ParseProxy(proxy);
  if (!proxy.empty() && !named) lobe::Trace("websocket: proxy %s is not one WinHTTP can use; going without it", proxy.substr(0, proxy.find("://")).c_str());
  return [userAgent, named](const std::string &url, WebSocket::Events events) -> std::unique_ptr<WebSocket> {
    return std::make_unique<WinHttpWebSocket>(userAgent, named, url, std::move(events));
  };
}

}  // namespace lobe::gateway
