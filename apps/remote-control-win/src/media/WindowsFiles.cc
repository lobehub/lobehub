#include "media/WindowsFiles.h"

#include <dwmapi.h>
#include <knownfolders.h>
#include <shlobj.h>
#include <userenv.h>
#include <wtsapi32.h>

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstring>
#include <nlohmann/json.hpp>
#include <random>
#include <vector>

namespace lobe::media {
namespace {

using stream::FileError;

constexpr auto kDropAnswerTimeout = std::chrono::seconds(10);

std::wstring Wide(const std::string &utf8) {
  if (utf8.empty()) return {};
  int size = MultiByteToWideChar(CP_UTF8, 0, utf8.data(), static_cast<int>(utf8.size()), nullptr, 0);
  std::wstring out(static_cast<size_t>(size), L'\0');
  MultiByteToWideChar(CP_UTF8, 0, utf8.data(), static_cast<int>(utf8.size()), out.data(), size);
  return out;
}

std::string Narrow(const std::wstring &wide) {
  if (wide.empty()) return {};
  int size = WideCharToMultiByte(CP_UTF8, 0, wide.data(), static_cast<int>(wide.size()), nullptr, 0, nullptr, nullptr);
  std::string out(static_cast<size_t>(size), '\0');
  WideCharToMultiByte(CP_UTF8, 0, wide.data(), static_cast<int>(wide.size()), out.data(), size, nullptr, nullptr);
  return out;
}

// What Windows says about an error code, for the viewer's list of transfers.
void SetError(FileError &error, DWORD code) {
  error.denied = code == ERROR_ACCESS_DENIED;
  wchar_t *text = nullptr;
  DWORD length = FormatMessageW(FORMAT_MESSAGE_ALLOCATE_BUFFER | FORMAT_MESSAGE_FROM_SYSTEM | FORMAT_MESSAGE_IGNORE_INSERTS, nullptr, code,
                                MAKELANGID(LANG_ENGLISH, SUBLANG_ENGLISH_US), reinterpret_cast<wchar_t *>(&text), 0, nullptr);
  if (!length) length = FormatMessageW(FORMAT_MESSAGE_ALLOCATE_BUFFER | FORMAT_MESSAGE_FROM_SYSTEM | FORMAT_MESSAGE_IGNORE_INSERTS,
                                       nullptr, code, 0, reinterpret_cast<wchar_t *>(&text), 0, nullptr);
  std::wstring message = length ? std::wstring(text, length) : L"Error " + std::to_wstring(code);
  if (text) LocalFree(text);
  while (!message.empty() && (message.back() == L'\n' || message.back() == L'\r' || message.back() == L' ')) message.pop_back();
  error.message = Narrow(message);
}

// The person signed in in this process's session: whom files are saved for and drops run as. Only
// SYSTEM may ask (the publisher is); anyone else gets nothing.
HANDLE UserToken() {
  DWORD session = 0;
  HANDLE token = nullptr;
  if (!ProcessIdToSessionId(GetCurrentProcessId(), &session) || !WTSQueryUserToken(session, &token)) return nullptr;
  return token;
}

// This thread acts as `token` while it lives; nothing changes for a null token.
class AsUser {
 public:
  explicit AsUser(HANDLE token) : impersonating_(token && ImpersonateLoggedOnUser(token)), ok_(!token || impersonating_) {}
  ~AsUser() {
    if (impersonating_) RevertToSelf();
  }
  explicit operator bool() const { return ok_; }

 private:
  bool impersonating_;
  bool ok_;
};

std::filesystem::path DownloadsOf(HANDLE token) {
  PWSTR path = nullptr;
  std::filesystem::path out;
  if (SUCCEEDED(SHGetKnownFolderPath(FOLDERID_Downloads, KF_FLAG_CREATE, token, &path))) out = path;
  CoTaskMemFree(path);
  if (!out.empty()) return out;
  // The known folder can be unavailable without COM on this thread; the profile's own is the default.
  wchar_t profile[MAX_PATH] = {};
  DWORD size = MAX_PATH;
  if (GetUserProfileDirectoryW(token, profile, &size)) {
    out = std::filesystem::path(profile) / L"Downloads";
    CreateDirectoryW(out.c_str(), nullptr);
  }
  return out;
}

std::wstring PartialName() {
  static std::mutex mutex;
  static std::mt19937_64 random{std::random_device{}()};
  std::lock_guard<std::mutex> lock(mutex);
  wchar_t name[64];
  swprintf_s(name, L".lobehub-%016llx%016llx.part", static_cast<unsigned long long>(random()), static_cast<unsigned long long>(random()));
  return name;
}

class WindowsPartial : public stream::PartialFile {
 public:
  WindowsPartial(HANDLE file, std::filesystem::path folder, HANDLE token) : file_(file), folder_(std::move(folder)), token_(token) {}
  ~WindowsPartial() override {
    if (!kept_) {
      // By handle: no path is looked up again, so nothing swapped in under the name can be removed.
      FILE_DISPOSITION_INFO dispose{TRUE};
      SetFileInformationByHandle(file_, FileDispositionInfo, &dispose, sizeof(dispose));
    }
    CloseHandle(file_);
    if (token_) CloseHandle(token_);
  }

  bool Write(const uint8_t *data, size_t size, FileError &error) override {
    while (size > 0) {
      DWORD written = 0;
      DWORD chunk = static_cast<DWORD>(std::min<size_t>(size, 1 << 20));
      if (!WriteFile(file_, data, chunk, &written, nullptr) || written == 0) {
        SetError(error, GetLastError());
        return false;
      }
      data += written;
      size -= written;
    }
    return true;
  }

  bool Keep(const std::string &name, std::string &path, bool &taken, FileError &error) override {
    taken = false;
    AsUser as(token_);
    if (!as) {
      SetError(error, GetLastError());
      return false;
    }
    std::wstring target = (folder_ / Wide(name)).wstring();
    // Renamed by handle and never over a file: one created meanwhile under the name stays.
    std::vector<uint8_t> buffer(sizeof(FILE_RENAME_INFO) + target.size() * sizeof(wchar_t), 0);
    auto *rename = reinterpret_cast<FILE_RENAME_INFO *>(buffer.data());
    rename->ReplaceIfExists = FALSE;
    rename->RootDirectory = nullptr;
    rename->FileNameLength = static_cast<DWORD>(target.size() * sizeof(wchar_t));
    memcpy(rename->FileName, target.data(), rename->FileNameLength);
    if (!SetFileInformationByHandle(file_, FileRenameInfo, rename, static_cast<DWORD>(buffer.size()))) {
      DWORD code = GetLastError();
      taken = code == ERROR_ALREADY_EXISTS || code == ERROR_FILE_EXISTS;
      SetError(error, code);
      return false;
    }
    kept_ = true;
    FILE_BASIC_INFO basic{};
    basic.FileAttributes = FILE_ATTRIBUTE_ARCHIVE;
    SetFileInformationByHandle(file_, FileBasicInfo, &basic, sizeof(basic));
    path = Narrow(target);
    return true;
  }

 private:
  HANDLE file_;
  std::filesystem::path folder_;
  HANDLE token_;
  bool kept_ = false;
};

RECT PrimaryDisplay() {
  MONITORINFO info{};
  info.cbSize = sizeof(info);
  GetMonitorInfoW(MonitorFromPoint(POINT{0, 0}, MONITOR_DEFAULTTOPRIMARY), &info);
  return info.rcMonitor;
}

std::wstring FileDescription(const std::wstring &path) {
  DWORD ignored = 0;
  DWORD size = GetFileVersionInfoSizeW(path.c_str(), &ignored);
  if (!size) return {};
  std::vector<uint8_t> data(size);
  if (!GetFileVersionInfoW(path.c_str(), 0, size, data.data())) return {};
  struct Translation {
    WORD language;
    WORD codePage;
  } *translations = nullptr;
  UINT length = 0;
  if (!VerQueryValueW(data.data(), L"\\VarFileInfo\\Translation", reinterpret_cast<void **>(&translations), &length) ||
      length < sizeof(Translation))
    return {};
  wchar_t key[64];
  swprintf_s(key, L"\\StringFileInfo\\%04x%04x\\FileDescription", translations[0].language, translations[0].codePage);
  wchar_t *description = nullptr;
  if (!VerQueryValueW(data.data(), key, reinterpret_cast<void **>(&description), &length) || length == 0) return {};
  return std::wstring(description);
}

// The app a window belongs to, as the person at the PC knows it ("Notepad", "Google Chrome").
std::string AppOf(HWND window) {
  DWORD pid = 0;
  GetWindowThreadProcessId(window, &pid);
  HANDLE process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
  if (!process) return {};
  wchar_t path[MAX_PATH * 2] = {};
  DWORD size = MAX_PATH * 2;
  bool found = QueryFullProcessImageNameW(process, 0, path, &size);
  CloseHandle(process);
  if (!found) return {};
  std::wstring stem = std::filesystem::path(path).stem().wstring();
  // A Store app's window is the frame host's; its title is the app's name.
  if (_wcsicmp(stem.c_str(), L"ApplicationFrameHost") == 0) {
    wchar_t title[256] = {};
    GetWindowTextW(window, title, 256);
    return Narrow(title);
  }
  std::wstring description = FileDescription(path);
  return Narrow(description.empty() ? stem : description);
}

struct WindowAtPoint {
  HWND window = nullptr;
  // The desktop itself (its icons), which a drop copies the files onto.
  bool desktop = false;
  RECT frame{};
  std::string app;
};

WindowAtPoint WindowAt(POINT point) {
  WindowAtPoint out;
  HWND hit = WindowFromPoint(point);
  if (!hit) return out;
  out.window = GetAncestor(hit, GA_ROOT);
  wchar_t kind[64] = {};
  GetClassNameW(out.window, kind, 64);
  out.desktop = wcscmp(kind, L"Progman") == 0 || wcscmp(kind, L"WorkerW") == 0;
  if (out.desktop) return out;
  // The frame as drawn: GetWindowRect includes the invisible resize borders.
  if (FAILED(DwmGetWindowAttribute(out.window, DWMWA_EXTENDED_FRAME_BOUNDS, &out.frame, sizeof(out.frame))))
    GetWindowRect(out.window, &out.frame);
  out.app = AppOf(out.window);
  return out;
}

// Starts `command` as the person signed in, on their desktop, handing it only the pipes given: none
// of the publisher's own handles reach a process that runs as them.
bool StartAsUser(HANDLE token, const std::wstring &program, std::wstring command, HANDLE input, HANDLE output,
                 PROCESS_INFORMATION &process) {
  STARTUPINFOEXW startup{};
  startup.StartupInfo.cb = sizeof(startup);
  startup.StartupInfo.lpDesktop = const_cast<wchar_t *>(L"winsta0\\default");
  std::vector<uint8_t> attributeBuffer;
  HANDLE inherited[2] = {input, output};
  bool pipes = input && output;
  if (pipes) {
    SIZE_T size = 0;
    InitializeProcThreadAttributeList(nullptr, 1, 0, &size);
    attributeBuffer.resize(size);
    startup.lpAttributeList = reinterpret_cast<LPPROC_THREAD_ATTRIBUTE_LIST>(attributeBuffer.data());
    if (!InitializeProcThreadAttributeList(startup.lpAttributeList, 1, 0, &size) ||
        !UpdateProcThreadAttribute(startup.lpAttributeList, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST, inherited, sizeof(inherited), nullptr,
                                   nullptr))
      return false;
    startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
    startup.StartupInfo.hStdInput = input;
    startup.StartupInfo.hStdOutput = output;
    startup.StartupInfo.hStdError = output;
  }
  void *environment = nullptr;
  CreateEnvironmentBlock(&environment, token, FALSE);
  BOOL started = CreateProcessAsUserW(token, program.c_str(), command.data(), nullptr, nullptr, pipes ? TRUE : FALSE,
                                      (pipes ? EXTENDED_STARTUPINFO_PRESENT : 0) | CREATE_UNICODE_ENVIRONMENT | CREATE_NO_WINDOW,
                                      environment, nullptr, &startup.StartupInfo, &process);
  if (environment) DestroyEnvironmentBlock(environment);
  if (pipes) DeleteProcThreadAttributeList(startup.lpAttributeList);
  return started;
}

// Runs the drop tool as the person signed in and returns what it printed up to its answer. A tool
// that gives none in time is ended; one that answered may stay a while for a slow drop target.
std::string LaunchDropTool(HANDLE token, POINT point, const std::vector<std::string> &paths) {
  std::wstring program(32768, L'\0');
  program.resize(GetModuleFileNameW(nullptr, program.data(), static_cast<DWORD>(program.size())));
  std::string input;
  for (const auto &path : paths) input += path + "\n";
  SECURITY_ATTRIBUTES inherit{sizeof(inherit), nullptr, TRUE};
  HANDLE inRead = nullptr, inWrite = nullptr, outRead = nullptr, outWrite = nullptr;
  if (!CreatePipe(&inRead, &inWrite, &inherit, static_cast<DWORD>(input.size() + 4096))) return {};
  if (!CreatePipe(&outRead, &outWrite, &inherit, 0)) {
    CloseHandle(inRead);
    CloseHandle(inWrite);
    return {};
  }
  SetHandleInformation(inWrite, HANDLE_FLAG_INHERIT, 0);
  SetHandleInformation(outRead, HANDLE_FLAG_INHERIT, 0);
  std::wstring command = L"\"" + program + L"\" --drop " + std::to_wstring(point.x) + L" " + std::to_wstring(point.y);
  PROCESS_INFORMATION process{};
  bool started = StartAsUser(token, program, command, inRead, outWrite, process);
  CloseHandle(inRead);
  CloseHandle(outWrite);
  std::string output;
  if (started) {
    DWORD written = 0;
    WriteFile(inWrite, input.data(), static_cast<DWORD>(input.size()), &written, nullptr);
    CloseHandle(inWrite);
    inWrite = nullptr;
    auto deadline = std::chrono::steady_clock::now() + kDropAnswerTimeout;
    bool answered = false;
    while (!answered) {
      DWORD available = 0;
      // Fails once the tool is gone and its end of the pipe with it.
      if (!PeekNamedPipe(outRead, nullptr, 0, nullptr, &available, nullptr)) break;
      if (available) {
        std::string chunk(available, '\0');
        DWORD read = 0;
        if (!ReadFile(outRead, chunk.data(), available, &read, nullptr)) break;
        output.append(chunk.data(), read);
        answered = output.find('\n') != std::string::npos;
        continue;
      }
      if (std::chrono::steady_clock::now() >= deadline) {
        TerminateProcess(process.hProcess, 1);
        break;
      }
      Sleep(20);
    }
    CloseHandle(process.hThread);
    CloseHandle(process.hProcess);
  }
  if (inWrite) CloseHandle(inWrite);
  CloseHandle(outRead);
  return output;
}

}  // namespace

POINT PointOnDisplay(const RECT &display, double x, double y) {
  auto clamp = [](double value) { return std::isfinite(value) ? std::min(1.0, std::max(0.0, value)) : 0.0; };
  return {display.left + static_cast<LONG>(std::lround(clamp(x) * (display.right - display.left - 1))),
          display.top + static_cast<LONG>(std::lround(clamp(y) * (display.bottom - display.top - 1)))};
}

stream::PictureRect RectOnDisplay(const RECT &display, const RECT &window) {
  double width = display.right - display.left;
  double height = display.bottom - display.top;
  if (width <= 0 || height <= 0) return {};
  auto clamp = [](double value) { return std::min(1.0, std::max(0.0, value)); };
  double x = clamp((window.left - display.left) / width);
  double y = clamp((window.top - display.top) / height);
  return {x, y, clamp((window.right - display.left) / width) - x, clamp((window.bottom - display.top) / height) - y};
}

std::optional<bool> ParseDropAnswer(const std::string &output) {
  size_t end = output.size();
  while (end > 0) {
    size_t start = output.rfind('\n', end - 1);
    start = start == std::string::npos ? 0 : start + 1;
    std::string line = output.substr(start, end - start);
    while (!line.empty() && (line.back() == '\r' || line.back() == ' ')) line.pop_back();
    if (!line.empty()) {
      auto answer = nlohmann::json::parse(line, nullptr, false);
      if (!answer.is_object()) return std::nullopt;
      auto dropped = answer.find("dropped");
      if (dropped == answer.end() || !dropped->is_boolean()) return std::nullopt;
      return dropped->get<bool>();
    }
    end = start == 0 ? 0 : start - 1;
  }
  return std::nullopt;
}

WindowsFiles::WindowsFiles(std::optional<std::filesystem::path> folder) : folder_(std::move(folder)) {}

WindowsFiles::~WindowsFiles() { drops_.Shutdown(); }

std::unique_ptr<stream::PartialFile> WindowsFiles::CreatePartial(FileError &error) {
  HANDLE token = folder_ ? nullptr : UserToken();
  if (!folder_ && !token) {
    error.message = "Nobody is signed in at this PC.";
    return nullptr;
  }
  std::unique_ptr<stream::PartialFile> partial;
  {
    AsUser as(token);
    if (!as) {
      SetError(error, GetLastError());
    } else {
      std::filesystem::path folder = folder_ ? *folder_ : DownloadsOf(token);
      if (folder.empty()) {
        error.message = "The Downloads folder of the person signed in at this PC could not be found.";
      } else {
        HANDLE file = CreateFileW((folder / PartialName()).c_str(), GENERIC_WRITE | DELETE, 0, nullptr, CREATE_NEW,
                                  FILE_ATTRIBUTE_HIDDEN | FILE_FLAG_SEQUENTIAL_SCAN, nullptr);
        if (file == INVALID_HANDLE_VALUE) {
          SetError(error, GetLastError());
        } else {
          partial = std::make_unique<WindowsPartial>(file, folder, token);
          token = nullptr;
        }
      }
    }
  }
  if (token) CloseHandle(token);
  return partial;
}

stream::DropTarget WindowsFiles::TargetAt(double x, double y) {
  RECT display = PrimaryDisplay();
  auto under = WindowAt(PointOnDisplay(display, x, y));
  stream::DropTarget target;
  target.droppable = true;
  if (!under.window || under.desktop) return target;
  target.rect = RectOnDisplay(display, under.frame);
  if (!under.app.empty()) target.app = under.app;
  return target;
}

// The drop runs as the person signed in, not as this SYSTEM process. An OLE drop is a conversation:
// the target (Explorer, Chrome) calls back into the source's data object, and COM refuses calls from
// a user's process into SYSTEM's; Explorer would also copy from paths only SYSTEM could read, and an
// elevated source cannot drop into a window of lower integrity at all. So the publisher starts its
// own program as that person (--drop, DropTool.h), which drags the files there with the mouse as
// they would: Explorer and the desktop copy them into the folder, and apps that take files open or
// attach them. Posting WM_DROPFILES ourselves is no way around it: its HDROP is memory of the
// sender's process. A window that refuses, one that runs elevated (UIPI turns the drag away) or one
// that has no drop target leaves the files in Downloads, and the viewer says so.
void WindowsFiles::Place(std::vector<std::string> paths, double x, double y, std::function<void(stream::DropOutcome)> done) {
  drops_.Post([paths = std::move(paths), x, y, done = std::move(done)] {
    POINT point = PointOnDisplay(PrimaryDisplay(), x, y);
    auto under = WindowAt(point);
    stream::DropOutcome outcome;
    if (!under.desktop && !under.app.empty()) outcome.app = under.app;
    if (HANDLE token = UserToken()) {
      outcome.dropped = ParseDropAnswer(LaunchDropTool(token, point, paths)).value_or(false);
      CloseHandle(token);
    }
    done(outcome);
  });
}

void WindowsFiles::Reveal(const std::string &path) {
  drops_.Post([path] {
    HANDLE token = UserToken();
    if (!token) return;
    wchar_t windows[MAX_PATH] = {};
    GetWindowsDirectoryW(windows, MAX_PATH);
    std::wstring explorer = std::wstring(windows) + L"\\explorer.exe";
    std::wstring command = L"\"" + explorer + L"\" /select,\"" + Wide(path) + L"\"";
    PROCESS_INFORMATION process{};
    if (StartAsUser(token, explorer, command, nullptr, nullptr, process)) {
      CloseHandle(process.hThread);
      CloseHandle(process.hProcess);
    }
    CloseHandle(token);
  });
}

}  // namespace lobe::media
