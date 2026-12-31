#pragma once

#include <windows.h>

#include <functional>
#include <mutex>
#include <string>
#include <thread>

#include "helper/HelperProtocol.h"

namespace lobe::helper {

// The string SID of the user this process runs as (S-1-5-21-…), empty when it cannot be read.
std::wstring CurrentUserSid();

// A named pipe that one client at a time talks newline-delimited lines over. Only SYSTEM and the
// user named by a string SID may open it, remote clients are refused, and the name is taken as the
// first instance, so a process that grabbed it earlier makes Start fail instead of sharing it. A
// client that sends a line longer than the limit is disconnected. Callbacks run on the server's
// thread.
class PipeServer {
 public:
  struct Callbacks {
    std::function<void()> connected;
    std::function<void(std::string)> line;
    std::function<void()> disconnected;
  };

  PipeServer() = default;
  PipeServer(const PipeServer &) = delete;
  PipeServer &operator=(const PipeServer &) = delete;
  ~PipeServer();

  bool Start(const std::wstring &name, const std::wstring &allowedSid, Callbacks callbacks, std::string &error,
             size_t maxLineBytes = kMaxLineBytes);
  // One line to the connected client, the newline added; false when none is connected.
  bool Send(const std::string &line);
  // Disconnects the client, if any, and closes the pipe. Callbacks no longer run once it returns.
  void Stop();

 private:
  void Run();
  // Reads lines until the client leaves, sends too long a line, or Stop; false on Stop.
  bool Serve();
  // Waits for the pending operation on `overlapped`; false when Stop came first (it is cancelled).
  bool Await(OVERLAPPED &overlapped, DWORD &transferred);

  HANDLE pipe_ = INVALID_HANDLE_VALUE;
  HANDLE stopEvent_ = nullptr;
  HANDLE readEvent_ = nullptr;
  HANDLE writeEvent_ = nullptr;
  Callbacks callbacks_;
  size_t maxLineBytes_ = kMaxLineBytes;
  std::mutex writeMutex_;
  bool connected_ = false;
  std::thread thread_;
};

}  // namespace lobe::helper
