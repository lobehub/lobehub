#pragma once

#include <functional>
#include <memory>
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

// WinHTTP's WebSocket, through the system's proxy settings.
WebSocketFactory WinHttpWebSockets(std::wstring userAgent);

}  // namespace lobe::gateway
