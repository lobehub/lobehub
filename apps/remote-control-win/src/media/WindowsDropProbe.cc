#include "media/WindowsDropProbe.h"

#include <wtsapi32.h>

#include <atomic>
#include <thread>

#include "media/WindowsFiles.h"
#include "stream/DropProbe.h"

namespace lobe::media {
namespace {

// The probe ends this long after the last point, should the publisher never close it.
constexpr DWORD kProbeIdleMs = 10000;
// A probe just started reads its first point once the program has loaded.
constexpr DWORD kFirstAnswerMs = 3000;
constexpr DWORD kAnswerMs = 1000;
// A line longer than this is no point: the probe stops reading.
constexpr size_t kMaxLine = 256;

}  // namespace

int RunDropProbe() {
  // Physical pixels, as the Remote Desktop picture has them.
  SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
  HANDLE activity = CreateEventW(nullptr, FALSE, FALSE, nullptr);
  if (!activity) return 3;
  std::atomic<bool> ended{false};
  std::thread reader([&] {
    HANDLE in = GetStdHandle(STD_INPUT_HANDLE);
    HANDLE out = GetStdHandle(STD_OUTPUT_HANDLE);
    std::string buffer;
    char chunk[512];
    DWORD read = 0;
    while (ReadFile(in, chunk, sizeof(chunk), &read, nullptr) && read > 0) {
      buffer.append(chunk, read);
      size_t end;
      while ((end = buffer.find('\n')) != std::string::npos) {
        auto point = stream::ParseProbePoint(buffer.substr(0, end));
        buffer.erase(0, end + 1);
        // A line that is no point is answered too, so the publisher never waits for one.
        std::string answer = stream::ProbeAnswerLine(point ? DropTargetOnScreen(point->first, point->second) : stream::DropTarget{});
        DWORD written = 0;
        WriteFile(out, answer.data(), static_cast<DWORD>(answer.size()), &written, nullptr);
      }
      if (buffer.size() > kMaxLine) break;
      SetEvent(activity);
    }
    ended = true;
    SetEvent(activity);
  });
  while (WaitForSingleObject(activity, kProbeIdleMs) == WAIT_OBJECT_0 && !ended) {
  }
  // Idle, the reader is still waiting on its input: it ends with the process.
  if (!ended) ExitProcess(0);
  reader.join();
  CloseHandle(activity);
  return 0;
}

DropProbe::~DropProbe() { Close(); }

std::optional<stream::DropTarget> DropProbe::Ask(uint32_t session, double x, double y) {
  if (session_ && *session_ != session) Close();
  std::string point = stream::ProbePointLine(x, y);
  // Twice at most: a probe that ended while idle is started again.
  for (int attempt = 0; attempt < 2; attempt++) {
    bool fresh = !process_;
    if (fresh && !Start(session)) return std::nullopt;
    DWORD written = 0;
    if (!WriteFile(input_, point.data(), static_cast<DWORD>(point.size()), &written, nullptr) || written != point.size()) {
      Close();
      continue;
    }
    std::string line;
    switch (ReadLine(fresh ? kFirstAnswerMs : kAnswerMs, line)) {
      case Read::Line:
        return stream::ParseProbeAnswer(line);
      case Read::Gone:
        Close();
        continue;
      case Read::Late:
        Close();
        return std::nullopt;
    }
  }
  return std::nullopt;
}

bool DropProbe::Start(uint32_t session) {
  HANDLE token = nullptr;
  if (!WTSQueryUserToken(session, &token)) return false;
  std::wstring program(32768, L'\0');
  program.resize(GetModuleFileNameW(nullptr, program.data(), static_cast<DWORD>(program.size())));
  SECURITY_ATTRIBUTES inherit{sizeof(inherit), nullptr, TRUE};
  HANDLE inRead = nullptr, inWrite = nullptr, outRead = nullptr, outWrite = nullptr;
  bool piped = CreatePipe(&inRead, &inWrite, &inherit, 0);
  if (piped && !CreatePipe(&outRead, &outWrite, &inherit, 0)) {
    CloseHandle(inRead);
    CloseHandle(inWrite);
    piped = false;
  }
  if (!piped) {
    CloseHandle(token);
    return false;
  }
  SetHandleInformation(inWrite, HANDLE_FLAG_INHERIT, 0);
  SetHandleInformation(outRead, HANDLE_FLAG_INHERIT, 0);
  PROCESS_INFORMATION process{};
  bool started = StartAsUser(token, program, L"\"" + program + L"\" --drop-probe", inRead, outWrite, process);
  CloseHandle(token);
  CloseHandle(inRead);
  CloseHandle(outWrite);
  if (!started) {
    CloseHandle(inWrite);
    CloseHandle(outRead);
    return false;
  }
  CloseHandle(process.hThread);
  process_ = process.hProcess;
  input_ = inWrite;
  output_ = outRead;
  session_ = session;
  pending_.clear();
  return true;
}

DropProbe::Read DropProbe::ReadLine(DWORD waitMs, std::string &line) {
  ULONGLONG deadline = GetTickCount64() + waitMs;
  for (;;) {
    size_t end = pending_.find('\n');
    if (end != std::string::npos) {
      line = pending_.substr(0, end);
      pending_.erase(0, end + 1);
      return Read::Line;
    }
    DWORD available = 0;
    // Fails once the probe is gone and its end of the pipe with it.
    if (!PeekNamedPipe(output_, nullptr, 0, nullptr, &available, nullptr)) return Read::Gone;
    if (available) {
      std::string chunk(available, '\0');
      DWORD read = 0;
      if (!ReadFile(output_, chunk.data(), available, &read, nullptr)) return Read::Gone;
      pending_.append(chunk.data(), read);
      // An answer is short; anything longer is not one.
      if (pending_.size() > 4096) return Read::Gone;
      continue;
    }
    if (GetTickCount64() >= deadline) return Read::Late;
    Sleep(2);
  }
}

void DropProbe::Close() {
  // The end of its input ends the probe; one that does not end soon is ended.
  if (input_) CloseHandle(input_);
  if (process_ && WaitForSingleObject(process_, 500) == WAIT_TIMEOUT) TerminateProcess(process_, 1);
  if (output_) CloseHandle(output_);
  if (process_) CloseHandle(process_);
  input_ = output_ = process_ = nullptr;
  session_.reset();
  pending_.clear();
}

}  // namespace lobe::media
