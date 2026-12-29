#include "service/Service.h"

#include <windows.h>
#include <sddl.h>
#include <userenv.h>
#include <wtsapi32.h>

#include <algorithm>
#include <cstdarg>
#include <cstdio>
#include <memory>
#include <mutex>
#include <string>
#include <vector>

#include "rc_public_key.h"
#include "service/Install.h"
#include "service/Signature.h"

namespace lobe::service {

void Log(const wchar_t *name, const char *format, ...) {
  static std::mutex mutex;
  std::lock_guard<std::mutex> lock(mutex);
  auto dir = DataDir() / L"logs";
  std::error_code code;
  std::filesystem::create_directories(dir, code);
  FILE *file = nullptr;
  if (_wfopen_s(&file, (dir / (std::wstring(name) + L".log")).c_str(), L"a") || !file) return;
  SYSTEMTIME now;
  GetLocalTime(&now);
  fprintf(file, "%04d-%02d-%02d %02d:%02d:%02d.%03d ", now.wYear, now.wMonth, now.wDay, now.wHour, now.wMinute, now.wSecond,
          now.wMilliseconds);
  va_list args;
  va_start(args, format);
  vfprintf(file, format, args);
  va_end(args);
  fputc('\n', file);
  fclose(file);
}

namespace {

SERVICE_STATUS_HANDLE statusHandle = nullptr;
SERVICE_STATUS status{};
HANDLE stopEvent = nullptr;
HANDLE sessionEvent = nullptr;

void Report(DWORD state, DWORD exitCode = NO_ERROR) {
  status.dwServiceType = SERVICE_WIN32_OWN_PROCESS;
  status.dwCurrentState = state;
  status.dwWin32ExitCode = exitCode;
  status.dwControlsAccepted =
      state == SERVICE_RUNNING ? SERVICE_ACCEPT_STOP | SERVICE_ACCEPT_SHUTDOWN | SERVICE_ACCEPT_SESSIONCHANGE : 0;
  status.dwWaitHint = state == SERVICE_RUNNING || state == SERVICE_STOPPED ? 0 : 10000;
  SetServiceStatus(statusHandle, &status);
}

void SetEnabled(bool enabled) {
  auto config = LoadConfig(ConfigFile());
  if (!config || config->enabled == enabled) return;
  config->enabled = enabled;
  SaveConfig(ConfigFile(), *config);
}

DWORD WINAPI Handler(DWORD control, DWORD, LPVOID, LPVOID) {
  switch (control) {
    case SERVICE_CONTROL_STOP:
    case SERVICE_CONTROL_SHUTDOWN:
      Report(SERVICE_STOP_PENDING);
      SetEvent(stopEvent);
      return NO_ERROR;
    case kDisableControl:
      // The user turned it off in LobeHub: it stays off across restarts until turned on again.
      Log(L"service", "turned off by the user");
      SetEnabled(false);
      Report(SERVICE_STOP_PENDING);
      SetEvent(stopEvent);
      return NO_ERROR;
    case SERVICE_CONTROL_SESSIONCHANGE:
      SetEvent(sessionEvent);
      return NO_ERROR;
    case SERVICE_CONTROL_INTERROGATE:
      return NO_ERROR;
    default:
      return ERROR_CALL_NOT_IMPLEMENTED;
  }
}

std::wstring TokenSid(HANDLE token) {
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
  return out;
}

// Who sits at the console: its session, if the user signed in there is the one who turned this on.
std::optional<DWORD> PinnedConsoleSession(const InstallConfig &config) {
  DWORD session = WTSGetActiveConsoleSessionId();
  if (session == 0xFFFFFFFF) return std::nullopt;
  HANDLE token = nullptr;
  if (!WTSQueryUserToken(session, &token)) return std::nullopt;
  std::wstring sid = TokenSid(token);
  CloseHandle(token);
  if (_wcsicmp(sid.c_str(), config.userSid.c_str()) != 0) return std::nullopt;
  return session;
}

// The version LobeHub's own copy offers, when it is newer than the installed one and signed. A hint
// only (the folder is the user's): what gets installed is checked again once copied.
std::optional<std::string> NewerPublisherOffered(const InstallConfig &config) {
  auto candidate = std::filesystem::path(config.appDir) / kProgramName;
  std::error_code code;
  if (!std::filesystem::exists(candidate, code)) return std::nullopt;
  auto offered = FileVersion(candidate);
  auto installed = FileVersion(PublisherProgram());
  if (!offered || (installed && !IsNewer(*offered, *installed))) return std::nullopt;
  if (!VerifyFile(candidate, PublicKey())) return std::nullopt;
  return offered;
}

// Takes LobeHub's own copy when it is newer and signed: an update reaches the PC without a prompt.
// Everything is decided on the copy in the protected folder, which the user cannot swap afterwards.
void UpdatePublisher(const InstallConfig &config) {
  auto candidate = std::filesystem::path(config.appDir) / kProgramName;
  std::error_code code;
  if (!std::filesystem::exists(candidate, code)) return;
  auto staged = PublisherProgram();
  staged += L".new";
  auto discard = [&] {
    DeleteFileW(staged.c_str());
    DeleteFileW(SignatureOf(staged).c_str());
  };
  if (!CopyFileW(candidate.c_str(), staged.c_str(), FALSE) || !CopyFileW(SignatureOf(candidate).c_str(), SignatureOf(staged).c_str(), FALSE)) {
    discard();
    return;
  }
  auto offered = FileVersion(staged);
  auto installed = FileVersion(PublisherProgram());
  if (!offered || (installed && !IsNewer(*offered, *installed))) {
    discard();
    return;
  }
  if (!VerifyFile(staged, PublicKey())) {
    Log(L"service", "ignored publisher %s from %ls: not signed", offered->c_str(), candidate.c_str());
    discard();
    return;
  }
  // The program first: a signature that moved without it would fail every start until a reinstall.
  if (!MoveFileExW(staged.c_str(), PublisherProgram().c_str(), MOVEFILE_REPLACE_EXISTING)) {
    Log(L"service", "could not replace the publisher (%lu)", GetLastError());
    discard();
    return;
  }
  if (!MoveFileExW(SignatureOf(staged).c_str(), SignatureOf(PublisherProgram()).c_str(), MOVEFILE_REPLACE_EXISTING))
    Log(L"service", "could not replace the publisher's signature (%lu)", GetLastError());
  Log(L"service", "updated the publisher to %s", offered->c_str());
}

class Publisher {
 public:
  ~Publisher() { Stop(); }
  bool running() const { return process_ != nullptr && WaitForSingleObject(process_, 0) == WAIT_TIMEOUT; }
  DWORD session() const { return session_; }
  ULONGLONG startedAt() const { return startedAt_; }

  // As SYSTEM in `session`, on the interactive desktop, so it can capture and inject there and
  // reach windows that run as administrator.
  bool Start(DWORD session, const InstallConfig &config) {
    Stop();
    if (!VerifyFile(PublisherProgram(), PublicKey())) {
      Log(L"service", "the publisher's signature does not check out; not starting it");
      return false;
    }
    HANDLE own = nullptr, token = nullptr;
    if (!OpenProcessToken(GetCurrentProcess(), TOKEN_ALL_ACCESS, &own)) return Fail("OpenProcessToken");
    bool duplicated = DuplicateTokenEx(own, MAXIMUM_ALLOWED, nullptr, SecurityImpersonation, TokenPrimary, &token);
    CloseHandle(own);
    if (!duplicated) return Fail("DuplicateTokenEx");
    if (!SetTokenInformation(token, TokenSessionId, &session, sizeof(session))) {
      CloseHandle(token);
      return Fail("SetTokenInformation");
    }
    SECURITY_ATTRIBUTES inherit{sizeof(inherit), nullptr, TRUE};
    stop_ = CreateEventW(&inherit, TRUE, FALSE, nullptr);
    retire_ = CreateEventW(&inherit, TRUE, FALSE, nullptr);
    retiring_ = false;
    std::wstring command = L"\"" + PublisherProgram().wstring() + L"\" " + Wide(config.publisherArgs) + L" --stop-event " +
                           std::to_wstring(reinterpret_cast<uintptr_t>(stop_)) + L" --retire-event " +
                           std::to_wstring(reinterpret_cast<uintptr_t>(retire_));
    void *environment = nullptr;
    CreateEnvironmentBlock(&environment, token, FALSE);
    STARTUPINFOW startup{};
    startup.cb = sizeof(startup);
    startup.lpDesktop = const_cast<wchar_t *>(L"winsta0\\default");
    PROCESS_INFORMATION process{};
    BOOL created = CreateProcessAsUserW(token, PublisherProgram().c_str(), command.data(), nullptr, nullptr, TRUE,
                                        CREATE_UNICODE_ENVIRONMENT | CREATE_NO_WINDOW, environment,
                                        PublisherProgram().parent_path().c_str(), &startup, &process);
    if (environment) DestroyEnvironmentBlock(environment);
    CloseHandle(token);
    if (!created) return Fail("CreateProcessAsUser");
    CloseHandle(process.hThread);
    process_ = process.hProcess;
    session_ = session;
    startedAt_ = GetTickCount64();
    Log(L"service", "started the publisher (pid %lu) in session %lu", process.dwProcessId, session);
    return true;
  }

  // Asks it to end its sessions (letting go of held keys), then makes sure it is gone.
  void Stop() {
    if (process_) {
      if (stop_) SetEvent(stop_);
      if (WaitForSingleObject(process_, 5000) != WAIT_OBJECT_0) TerminateProcess(process_, 1);
      CloseHandle(process_);
      process_ = nullptr;
      Log(L"service", "stopped the publisher");
    }
    if (stop_) CloseHandle(stop_);
    stop_ = nullptr;
    if (retire_) CloseHandle(retire_);
    retire_ = nullptr;
  }

  // A newer publisher is waiting: this one exits once nobody watches, and the loop starts the new one.
  void Retire() {
    if (!retire_ || retiring_) return;
    retiring_ = true;
    SetEvent(retire_);
  }

 private:
  bool Fail(const char *what) {
    Log(L"service", "%s failed (%lu)", what, GetLastError());
    if (stop_) CloseHandle(stop_);
    stop_ = nullptr;
    if (retire_) CloseHandle(retire_);
    retire_ = nullptr;
    return false;
  }

  HANDLE process_ = nullptr;
  HANDLE stop_ = nullptr;
  HANDLE retire_ = nullptr;
  bool retiring_ = false;
  DWORD session_ = 0;
  ULONGLONG startedAt_ = 0;
};

void WINAPI ServiceMain(DWORD argc, LPWSTR *argv) {
  statusHandle = RegisterServiceCtrlHandlerExW(kServiceName, Handler, nullptr);
  if (!statusHandle) return;
  stopEvent = CreateEventW(nullptr, TRUE, FALSE, nullptr);
  sessionEvent = CreateEventW(nullptr, FALSE, FALSE, nullptr);
  Report(SERVICE_START_PENDING);
  for (DWORD i = 1; i < argc; i++) {
    // LobeHub's switch starts the service with --enable: on from now on.
    if (_wcsicmp(argv[i], L"--enable") == 0) SetEnabled(true);
  }
  auto config = LoadConfig(ConfigFile());
  if (!config || !config->enabled) {
    Log(L"service", config ? "turned off; not starting" : "no configuration; not starting");
    Report(SERVICE_STOPPED);
    return;
  }
  Report(SERVICE_RUNNING);
  Log(L"service", "running for %ls", config->userSid.c_str());

  Publisher publisher;
  DWORD backoff = 1000;
  ULONGLONG nextTry = 0;
  bool wasRunning = false;
  ULONGLONG nextUpdateCheck = 0;
  HANDLE events[2] = {stopEvent, sessionEvent};
  for (bool first = true;; first = false) {
    if (!first && WaitForMultipleObjects(2, events, FALSE, 2000) == WAIT_OBJECT_0) break;
    ULONGLONG now = GetTickCount64();
    bool running = publisher.running();
    if (wasRunning && !running) {
      // It exited on its own: soon after starting means something is wrong, so wait longer each time.
      backoff = now - publisher.startedAt() < 30000 ? std::min<DWORD>(backoff * 2, 60000) : 1000;
      nextTry = now + backoff;
      Log(L"service", "the publisher exited; next start in %lu ms", backoff);
    }
    wasRunning = running;
    auto session = PinnedConsoleSession(*config);
    if (running && (!session || *session != publisher.session())) {
      // Signed out, locked to another user, or switched: not a failure, so no wait.
      publisher.Stop();
      wasRunning = false;
      nextTry = 0;
    }
    if (running && now >= nextUpdateCheck) {
      // LobeHub updated itself while the publisher runs (a PC that only sleeps never restarts it).
      nextUpdateCheck = now + 60000;
      if (auto offered = NewerPublisherOffered(*config)) {
        Log(L"service", "publisher %s is waiting; retiring the running one when nobody watches", offered->c_str());
        publisher.Retire();
      }
    }
    if (!session || publisher.running() || now < nextTry) continue;
    UpdatePublisher(*config);
    if (publisher.Start(*session, *config)) {
      wasRunning = true;
    } else {
      backoff = std::min<DWORD>(backoff * 2, 60000);
      nextTry = now + backoff;
    }
  }
  publisher.Stop();
  Log(L"service", "stopped");
  Report(SERVICE_STOPPED);
}

}  // namespace

int RunService() {
  SERVICE_TABLE_ENTRYW table[] = {{const_cast<wchar_t *>(kServiceName), ServiceMain}, {nullptr, nullptr}};
  return StartServiceCtrlDispatcherW(table) ? 0 : static_cast<int>(GetLastError());
}

}  // namespace lobe::service
