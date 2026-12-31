#include <windows.h>
#include <wtsapi32.h>

#include <chrono>
#include <nlohmann/json.hpp>
#include <string>
#include <thread>

#include "media/WindowsFiles.h"
#include "media/WindowsRdp.h"

namespace lobe::media {
namespace {

using nlohmann::json;

// The catcher answers what the drag carries within its own wait (DragCatch.cc) plus its start; the copy
// can take long for a big folder, but not forever.
constexpr auto kFilesTimeout = std::chrono::seconds(5);
constexpr auto kCopyTimeout = std::chrono::minutes(30);

// Reads one line from the tool, or nothing when it ends or the time is up.
std::optional<std::string> ReadLine(HANDLE pipe, std::string &buffer, std::chrono::steady_clock::time_point deadline) {
  for (;;) {
    auto newline = buffer.find('\n');
    if (newline != std::string::npos) {
      std::string line = buffer.substr(0, newline);
      buffer.erase(0, newline + 1);
      return line;
    }
    DWORD available = 0;
    if (!PeekNamedPipe(pipe, nullptr, 0, nullptr, &available, nullptr)) return std::nullopt;
    if (available) {
      std::string chunk(available, '\0');
      DWORD read = 0;
      if (!ReadFile(pipe, chunk.data(), available, &read, nullptr)) return std::nullopt;
      buffer.append(chunk.data(), read);
      continue;
    }
    if (std::chrono::steady_clock::now() >= deadline) return std::nullopt;
    Sleep(20);
  }
}

std::vector<stream::RdpHost::DragFile> ParseFiles(const std::string &line) {
  std::vector<stream::RdpHost::DragFile> out;
  auto value = json::parse(line, nullptr, false);
  if (!value.is_object() || !value.contains("files") || !value["files"].is_array()) return out;
  for (const auto &entry : value["files"]) {
    if (!entry.is_object() || !entry.value("name", json()).is_string()) continue;
    stream::RdpHost::DragFile file;
    file.name = entry["name"].get<std::string>();
    file.size = entry.value("size", uint64_t(0));
    file.folder = entry.value("folder", false);
    out.push_back(std::move(file));
    if (out.size() >= 1000) break;
  }
  return out;
}

}  // namespace

// The catcher runs in the Remote Desktop session as the person signed in there, as drops do: only
// there does Windows' drag loop see its window, and only there is \\tsclient the viewer's Mac.
void WindowsRdp::DragOut(int x, int y, uint32_t id, std::function<void(std::vector<DragFile>)> files,
                         std::function<void(bool copied, std::string error)> copied) {
  std::thread([x, y, id, files = std::move(files), copied = std::move(copied)] {
    auto session = PickDropSession(RdpSessions());
    HANDLE token = nullptr;
    if (!session || !WTSQueryUserToken(*session, &token)) {
      files({});
      return;
    }
    std::wstring program(32768, L'\0');
    program.resize(GetModuleFileNameW(nullptr, program.data(), static_cast<DWORD>(program.size())));
    std::wstring into = L"\\\\tsclient\\LobeHub\\.drag-out\\" + std::to_wstring(id);
    std::wstring command = L"\"" + program + L"\" --drag-catch " + std::to_wstring(x) + L" " + std::to_wstring(y) + L" \"" +
                           into + L"\"";
    SECURITY_ATTRIBUTES inherit{sizeof(inherit), nullptr, TRUE};
    // StartAsUser hands over both pipes or none; the catcher reads nothing from its input.
    HANDLE inRead = nullptr, inWrite = nullptr, outRead = nullptr, outWrite = nullptr;
    if (!CreatePipe(&inRead, &inWrite, &inherit, 0) || !CreatePipe(&outRead, &outWrite, &inherit, 0)) {
      for (HANDLE handle : {inRead, inWrite, outRead, outWrite})
        if (handle) CloseHandle(handle);
      CloseHandle(token);
      files({});
      return;
    }
    SetHandleInformation(inWrite, HANDLE_FLAG_INHERIT, 0);
    SetHandleInformation(outRead, HANDLE_FLAG_INHERIT, 0);
    PROCESS_INFORMATION process{};
    bool started = StartAsUser(token, program, command, inRead, outWrite, process);
    CloseHandle(inRead);
    CloseHandle(inWrite);
    CloseHandle(outWrite);
    CloseHandle(token);
    if (!started) {
      CloseHandle(outRead);
      files({});
      return;
    }
    std::string buffer;
    auto first = ReadLine(outRead, buffer, std::chrono::steady_clock::now() + kFilesTimeout);
    auto caught = first ? ParseFiles(*first) : std::vector<DragFile>{};
    bool any = !caught.empty();
    files(std::move(caught));
    if (any) {
      auto second = ReadLine(outRead, buffer, std::chrono::steady_clock::now() + kCopyTimeout);
      auto answer = second ? json::parse(*second, nullptr, false) : json();
      if (answer.is_object() && answer.value("copied", false)) {
        copied(true, {});
      } else {
        std::string error = answer.is_object() ? answer.value("error", std::string()) : std::string();
        copied(false, error.empty() ? "Windows did not finish copying the files." : error);
      }
    }
    // A catcher still waiting (no drag came, or a copy past its time) has nothing more to do.
    if (WaitForSingleObject(process.hProcess, 0) == WAIT_TIMEOUT) TerminateProcess(process.hProcess, 1);
    CloseHandle(process.hThread);
    CloseHandle(process.hProcess);
    CloseHandle(outRead);
  }).detach();
}

}  // namespace lobe::media
