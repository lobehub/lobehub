#pragma once

#include <functional>
#include <memory>
#include <optional>
#include <string>

namespace lobe::gateway {

// One WebSocket connection, opening as soon as it is made. Events arrive on the socket's own
// thread; after Close() returns none arrive.
class WebSocket {
 public:
  struct Events {
    std::function<void()> opened;
    std::function<void(std::string)> message;
    // The close reason the server sent, empty when it went away without one or never opened.
    std::function<void(std::string)> closed;
  };
  virtual ~WebSocket() = default;
  virtual void Send(const std::string &text) = 0;
  virtual void Close() = 0;
};

using WebSocketFactory = std::function<std::unique_ptr<WebSocket>(const std::string &url, WebSocket::Events events)>;

// An http(s) proxy as WinHTTP takes it: "host:port" and the credentials, if the URL has them.
// Nothing for an empty URL or one WinHTTP cannot use (SOCKS).
struct NamedProxy {
  std::string server;
  std::string username;
  std::string password;
  bool operator==(const NamedProxy &) const = default;
};
std::optional<NamedProxy> ParseProxy(const std::string &url);

// WinHTTP's WebSocket: through `proxy` when it names one WinHTTP can use, otherwise the proxy
// settings Windows has for this process.
WebSocketFactory WinHttpWebSockets(std::wstring userAgent, std::string proxy = {});

}  // namespace lobe::gateway
