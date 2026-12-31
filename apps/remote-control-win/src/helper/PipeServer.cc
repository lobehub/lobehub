#include "helper/PipeServer.h"

#include <sddl.h>

#include <memory>
#include <vector>

namespace lobe::helper {
namespace {

std::string LastErrorText(const char *what) { return std::string(what) + " failed (" + std::to_string(GetLastError()) + ")"; }

}  // namespace

std::wstring CurrentUserSid() {
  HANDLE token = nullptr;
  if (!OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &token)) return {};
  DWORD size = 0;
  GetTokenInformation(token, TokenUser, nullptr, 0, &size);
  std::vector<BYTE> buffer(size);
  std::wstring out;
  if (size && GetTokenInformation(token, TokenUser, buffer.data(), size, &size)) {
    LPWSTR text = nullptr;
    if (ConvertSidToStringSidW(reinterpret_cast<TOKEN_USER *>(buffer.data())->User.Sid, &text)) {
      out = text;
      LocalFree(text);
    }
  }
  CloseHandle(token);
  return out;
}

PipeServer::~PipeServer() { Stop(); }

bool PipeServer::Start(const std::wstring &name, const std::wstring &allowedSid, Callbacks callbacks, std::string &error,
                       size_t maxLineBytes) {
  if (allowedSid.empty() || allowedSid.find_first_of(L"();") != std::wstring::npos) {
    error = "no user to open the pipe for";
    return false;
  }
  // Protected DACL: SYSTEM, and read and write for the one user; nobody else, not even Administrators.
  std::wstring sddl = L"D:P(A;;GA;;;SY)(A;;GRGW;;;" + allowedSid + L")";
  PSECURITY_DESCRIPTOR descriptor = nullptr;
  if (!ConvertStringSecurityDescriptorToSecurityDescriptorW(sddl.c_str(), SDDL_REVISION_1, &descriptor, nullptr)) {
    error = LastErrorText("ConvertStringSecurityDescriptorToSecurityDescriptor");
    return false;
  }
  SECURITY_ATTRIBUTES attributes{sizeof(attributes), descriptor, FALSE};
  pipe_ = CreateNamedPipeW(name.c_str(), PIPE_ACCESS_DUPLEX | FILE_FLAG_OVERLAPPED | FILE_FLAG_FIRST_PIPE_INSTANCE,
                           PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS, 1, 64 * 1024,
                           64 * 1024, 0, &attributes);
  LocalFree(descriptor);
  if (pipe_ == INVALID_HANDLE_VALUE) {
    error = LastErrorText("CreateNamedPipe");
    return false;
  }
  stopEvent_ = CreateEventW(nullptr, TRUE, FALSE, nullptr);
  readEvent_ = CreateEventW(nullptr, TRUE, FALSE, nullptr);
  writeEvent_ = CreateEventW(nullptr, TRUE, FALSE, nullptr);
  callbacks_ = std::move(callbacks);
  maxLineBytes_ = maxLineBytes;
  thread_ = std::thread([this] { Run(); });
  return true;
}

bool PipeServer::Await(OVERLAPPED &overlapped, DWORD &transferred) {
  HANDLE events[2] = {overlapped.hEvent, stopEvent_};
  DWORD which = WaitForMultipleObjects(2, events, FALSE, INFINITE);
  if (which != WAIT_OBJECT_0) {
    CancelIoEx(pipe_, &overlapped);
    GetOverlappedResult(pipe_, &overlapped, &transferred, TRUE);
    return false;
  }
  return true;
}

void PipeServer::Run() {
  for (;;) {
    OVERLAPPED overlapped{};
    overlapped.hEvent = readEvent_;
    ResetEvent(readEvent_);
    DWORD transferred = 0;
    if (!ConnectNamedPipe(pipe_, &overlapped)) {
      DWORD error = GetLastError();
      if (error == ERROR_IO_PENDING) {
        if (!Await(overlapped, transferred)) return;
        if (!GetOverlappedResult(pipe_, &overlapped, &transferred, FALSE)) {
          DisconnectNamedPipe(pipe_);
          continue;
        }
      } else if (error != ERROR_PIPE_CONNECTED) {
        // A client that came and went before we accepted it: start over.
        DisconnectNamedPipe(pipe_);
        if (WaitForSingleObject(stopEvent_, 50) == WAIT_OBJECT_0) return;
        continue;
      }
    }
    {
      std::lock_guard<std::mutex> lock(writeMutex_);
      connected_ = true;
    }
    if (callbacks_.connected) callbacks_.connected();
    bool keepGoing = Serve();
    {
      std::lock_guard<std::mutex> lock(writeMutex_);
      connected_ = false;
      FlushFileBuffers(pipe_);
      DisconnectNamedPipe(pipe_);
    }
    if (callbacks_.disconnected) callbacks_.disconnected();
    if (!keepGoing) return;
  }
}

bool PipeServer::Serve() {
  std::string pending;
  std::vector<char> buffer(64 * 1024);
  for (;;) {
    OVERLAPPED overlapped{};
    overlapped.hEvent = readEvent_;
    ResetEvent(readEvent_);
    DWORD read = 0;
    if (!ReadFile(pipe_, buffer.data(), static_cast<DWORD>(buffer.size()), &read, &overlapped)) {
      if (GetLastError() != ERROR_IO_PENDING) return true;
      if (!Await(overlapped, read)) return false;
      if (!GetOverlappedResult(pipe_, &overlapped, &read, FALSE)) return true;
    }
    pending.append(buffer.data(), read);
    size_t start = 0;
    for (size_t newline = pending.find('\n'); newline != std::string::npos; newline = pending.find('\n', start)) {
      if (newline - start > maxLineBytes_) return true;
      if (newline > start && callbacks_.line) callbacks_.line(pending.substr(start, newline - start));
      start = newline + 1;
    }
    pending.erase(0, start);
    // What is left is one unfinished line.
    if (pending.size() > maxLineBytes_) return true;
  }
}

bool PipeServer::Send(const std::string &line) {
  std::lock_guard<std::mutex> lock(writeMutex_);
  if (!connected_) return false;
  std::string framed = line + "\n";
  OVERLAPPED overlapped{};
  overlapped.hEvent = writeEvent_;
  ResetEvent(writeEvent_);
  DWORD written = 0;
  if (!WriteFile(pipe_, framed.data(), static_cast<DWORD>(framed.size()), &written, &overlapped)) {
    if (GetLastError() != ERROR_IO_PENDING) return false;
    if (!GetOverlappedResult(pipe_, &overlapped, &written, TRUE)) return false;
  }
  return written == framed.size();
}

void PipeServer::Stop() {
  if (stopEvent_) SetEvent(stopEvent_);
  if (thread_.joinable()) thread_.join();
  if (pipe_ != INVALID_HANDLE_VALUE) CloseHandle(pipe_);
  pipe_ = INVALID_HANDLE_VALUE;
  for (HANDLE *event : {&stopEvent_, &readEvent_, &writeEvent_}) {
    if (*event) CloseHandle(*event);
    *event = nullptr;
  }
}

}  // namespace lobe::helper
