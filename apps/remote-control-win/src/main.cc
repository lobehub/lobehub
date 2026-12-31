// lobehub-remote-control.exe: one program, several roles.
//   --install <request file>   elevated, from LobeHub's switch: copy, configure and start the service
//   --uninstall                elevated: remove the service, its files and its configuration
//   --service                  the LocalSystem service (started by the service manager)
//   --publisher                the publisher, which the service starts as SYSTEM in the user's session
//   --probe-capture            captures one frame and logs how it went (diagnostics)
//   --version

#include <windows.h>
#include <shellapi.h>
#include <timeapi.h>

#include <algorithm>
#include <chrono>
#include <csignal>
#include <exception>
#include <condition_variable>
#include <cstdio>
#include <memory>
#include <mutex>
#include <string>
#include <vector>

#include "app/PublisherRuntime.h"
#include "input/InputBridge.h"
#include "media/DragCatch.h"
#include "media/DropTool.h"
#include "media/WindowsDropProbe.h"
#include "media/WindowsDesktop.h"
#include "media/WindowsRdp.h"
#include "service/Install.h"
#include "service/Service.h"
#include "stream/SharedDisplay.h"
#include "ui/PresencePill.h"

namespace {

using namespace lobe;

std::string HostName() {
  wchar_t name[256] = {};
  DWORD size = 256;
  if (!GetComputerNameExW(ComputerNameDnsHostname, name, &size)) return "windows-pc";
  return service::Narrow(name);
}

std::string Joined(const std::vector<helper::PublishingSession> &sessions) {
  std::string names;
  for (const auto &session : sessions) names += (names.empty() ? "" : ", ") + session.viewerName;
  return names;
}

int RunPublisher(HANDLE stopEvent, HANDLE retireEvent, HANDLE rdpEvent, HANDLE handBackEvent) {
  SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
  // A 1 ms timer for this process (process-scoped since Windows 10 2004). On the default 15.6 ms
  // tick every wait is rounded up to it: the capture loop's sleep until the next frame, the
  // encoder's 1 ms poll for its events and libdatachannel's 2 ms video pacer. Capture then gets
  // about 32 frames a second, the encoder about 13, and the pacer falls behind. It only looked
  // fine while another program (a browser playing video) happened to hold the timer at 1 ms.
  bool timerRaised = timeBeginPeriod(1) == TIMERR_NOERROR;
  struct TimerPeriod {
    bool raised;
    ~TimerPeriod() {
      if (raised) timeEndPeriod(1);
    }
  } timerPeriod{timerRaised};
  auto config = service::LoadConfig(service::ConfigFile());
  if (!config) {
    service::Log(L"publisher", "no configuration");
    return 1;
  }
  // Remote Desktop over the stream, offered only when the service passed the events it watches.
  media::WindowsRdp rdp(rdpEvent, handBackEvent, config->userSid);
  media::WindowsDesktop windowsDesktop(&rdp);
  // Every viewer shares one capture: Windows duplicates the screen once per process.
  stream::SharedDisplay desktop(windowsDesktop);
  // Built before the runtime and gone after it: the runtime reports to it until it stops.
  app::PublisherRuntime *running = nullptr;
  ui::PresencePill pill([&running] {
    if (running) running->EndAll();
  });
  app::PublisherRuntime::Options options;
  options.pinned = {config->userSid, config->userId, config->serverUrl, *crypto::FromHex(config->pipeSecret), config->gatewayUrl};
  options.version = LOBEHUB_RC_VERSION;
  options.connectionId = config->connectionId;
  options.hostname = HostName();
  options.platform = &desktop;
  options.refusedGrantsFile = service::DataDir() / L"refused-grants.json";
  options.openInput = [] {
    auto bridge = std::make_shared<input::InputBridge>(input::OpenDesktopInput());
    return std::function<void(const stream::InputMessage &)>([bridge](const stream::InputMessage &message) { bridge->Apply(message); });
  };
  options.onPublishing = [&pill](const std::vector<helper::PublishingSession> &sessions) {
    service::Log(L"publisher", "watching: %s", sessions.empty() ? "nobody" : Joined(sessions).c_str());
    pill.Update(sessions);
  };
  options.onLocale = [&pill](const std::string &locale) { pill.SetLocale(locale); };
  options.log = [](const std::string &line) { service::Log(L"publisher", "%s", line.c_str()); };
  app::PublisherRuntime runtime(options);
  running = &runtime;
  std::string error;
  if (!runtime.Start(error)) {
    service::Log(L"publisher", "could not start: %s", error.c_str());
    return 1;
  }
  service::Log(L"publisher", "running %s as %s; Remote Desktop over the stream %s", LOBEHUB_RC_VERSION, options.hostname.c_str(),
               !rdpEvent ? "needs a newer service" : media::RemoteDesktopEnabled() ? "offered" : "off (Remote Desktop is disabled)");
  // The service sets the retire event when LobeHub brought a newer publisher: this one exits once
  // nobody is watching, and the service starts the new one.
  HANDLE idle = CreateEventW(nullptr, TRUE, FALSE, nullptr);
  bool retiring = false;
  for (;;) {
    std::vector<HANDLE> handles;
    if (stopEvent) handles.push_back(stopEvent);
    if (retireEvent && !retiring) handles.push_back(retireEvent);
    handles.push_back(idle);
    DWORD woke = WaitForMultipleObjects(static_cast<DWORD>(handles.size()), handles.data(), FALSE, INFINITE);
    if (woke >= WAIT_OBJECT_0 + handles.size()) break;
    HANDLE which = handles[woke - WAIT_OBJECT_0];
    if (which == retireEvent) {
      retiring = true;
      service::Log(L"publisher", "a newer publisher is waiting");
      runtime.RetireWhenIdle([idle] { SetEvent(idle); });
      continue;
    }
    break;
  }
  CloseHandle(idle);
  runtime.Stop();
  running = nullptr;
  service::Log(L"publisher", "stopped");
  return 0;
}

std::vector<uint8_t> ToAnnexB(const AvccAccessUnit &unit) {
  static const uint8_t start[] = {0, 0, 0, 1};
  std::vector<uint8_t> out;
  for (const auto &set : unit.paramSets) {
    out.insert(out.end(), start, start + 4);
    out.insert(out.end(), set.begin(), set.end());
  }
  for (size_t at = 0; at + 4 <= unit.data.size();) {
    size_t length = (size_t(unit.data[at]) << 24) | (size_t(unit.data[at + 1]) << 16) | (size_t(unit.data[at + 2]) << 8) | unit.data[at + 3];
    at += 4;
    if (at + length > unit.data.size()) break;
    out.insert(out.end(), start, start + 4);
    out.insert(out.end(), unit.data.begin() + at, unit.data.begin() + at + length);
    at += length;
  }
  return out;
}

// Whether the display can be captured from here (as SYSTEM in the session, say), and with what.
int ProbeCapture() {
  SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
  SetEnvironmentVariableW(L"LOBEHUB_WIN_STREAM_TRACE", (service::DataDir() / L"logs" / L"capture-trace.log").c_str());
  service::Log(L"probe", "probing capture");
  media::WindowsDesktop desktop;
  std::mutex mutex;
  std::condition_variable changed;
  int frames = 0;
  bool key = false;
  std::vector<uint8_t> annexB;
  std::string error;
  auto capture = desktop.OpenDisplay({1280, 720, 60, 8'000'000},
                                     [&](stream::EncodedFrame &&frame) {
                                       std::lock_guard<std::mutex> lock(mutex);
                                       frames++;
                                       if (frame.unit.key && !key) annexB = ToAnnexB(frame.unit);
                                       key = key || frame.unit.key;
                                       changed.notify_all();
                                     },
                                     [](std::string) {}, error);
  if (!capture) {
    service::Log(L"probe", "capture failed: %s", error.c_str());
    return 1;
  }
  std::unique_lock<std::mutex> lock(mutex);
  bool got = changed.wait_for(lock, std::chrono::seconds(5), [&] { return frames > 0; });
  lock.unlock();
  auto cursor = desktop.CurrentCursor();
  service::Log(L"probe", "frames %d keyframe %d cursor %s", frames, key ? 1 : 0, cursor ? cursor->id.c_str() : "none");
  capture->Close();
  // The picture itself, for a person to look at (ffmpeg -i probe.h264 probe.png).
  if (!annexB.empty()) {
    FILE *out = nullptr;
    if (!_wfopen_s(&out, (service::DataDir() / L"logs" / L"probe.h264").c_str(), L"wb") && out) {
      fwrite(annexB.data(), 1, annexB.size(), out);
      fclose(out);
    }
  }
  return got ? 0 : 1;
}

// A crash leaves a line saying what and where, for the logs a person can send us.
LONG WINAPI LogCrash(EXCEPTION_POINTERS *exception) {
  auto *record = exception->ExceptionRecord;
  HMODULE module = nullptr;
  GetModuleHandleExW(GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS | GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT,
                     static_cast<LPCWSTR>(record->ExceptionAddress), &module);
  wchar_t name[MAX_PATH] = L"?";
  if (module) GetModuleFileNameW(module, name, MAX_PATH);
  service::Log(L"crash", "exception 0x%08lx at %p (%ls+0x%llx)", record->ExceptionCode, record->ExceptionAddress, name,
               static_cast<unsigned long long>(reinterpret_cast<uintptr_t>(record->ExceptionAddress) - reinterpret_cast<uintptr_t>(module)));
  return EXCEPTION_CONTINUE_SEARCH;
}

void Print(const std::string &text) {
  if (AttachConsole(ATTACH_PARENT_PROCESS)) {
    DWORD written = 0;
    WriteFile(GetStdHandle(STD_OUTPUT_HANDLE), text.data(), static_cast<DWORD>(text.size()), &written, nullptr);
  }
}

}  // namespace

int WINAPI wWinMain(HINSTANCE, HINSTANCE, PWSTR, int) {
  SetUnhandledExceptionFilter(LogCrash);
  // An exception escaping a thread ends in terminate and abort, which the filter above never sees.
  std::set_terminate([] {
    std::string what = "unknown";
    try {
      if (auto current = std::current_exception()) std::rethrow_exception(current);
    } catch (const std::exception &error) {
      what = error.what();
    } catch (...) {
    }
    service::Log(L"crash", "terminate: %s", what.c_str());
    std::abort();
  });
  std::signal(SIGABRT, [](int) { service::Log(L"crash", "abort"); });
  int argc = 0;
  LPWSTR *argv = CommandLineToArgvW(GetCommandLineW(), &argc);
  std::vector<std::wstring> args(argv + 1, argv + argc);
  LocalFree(argv);
  auto has = [&](const wchar_t *flag) { return std::find(args.begin(), args.end(), flag) != args.end(); };
  auto after = [&](const wchar_t *flag) -> std::wstring {
    auto it = std::find(args.begin(), args.end(), flag);
    return it != args.end() && it + 1 != args.end() ? *(it + 1) : L"";
  };

  if (has(L"--version")) {
    Print(std::string(LOBEHUB_RC_VERSION) + "\n");
    return 0;
  }
  if (has(L"--service")) return service::RunService();
  if (has(L"--install") || has(L"--uninstall")) {
    std::string error;
    bool ok = has(L"--install") ? service::Install(after(L"--install"), error) : service::Uninstall(error);
    // Uninstalling leaves nothing behind, logs included.
    if (has(L"--install")) service::Log(L"install", "install: %s", ok ? "done" : error.c_str());
    if (!ok) Print(error + "\n");
    return ok ? 0 : 1;
  }
  if (has(L"--probe-capture")) return ProbeCapture();
  if (has(L"--show-pill")) {
    // Diagnostics: the pill as a viewer named on the command line would see it, until Disconnect.
    SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    HANDLE done = CreateEventW(nullptr, TRUE, FALSE, nullptr);
    ui::PresencePill pill([done] { SetEvent(done); }, has(L"--capturable"));
    std::string locale = service::Narrow(after(L"--locale"));
    if (!locale.empty()) pill.SetLocale(locale);
    helper::PublishingSession session;
    session.viewerName = service::Narrow(after(L"--show-pill"));
    session.startedAt = static_cast<double>(std::chrono::duration_cast<std::chrono::milliseconds>(
                                                std::chrono::system_clock::now().time_since_epoch())
                                                .count()) -
                        754000;
    pill.Update({session});
    WaitForSingleObject(done, has(L"--capturable") ? 8000 : 60000);
    return 0;
  }
  // Started by the publisher as the signed-in user to hand dropped files to the window under a point.
  if (has(L"--drop")) return media::RunDropTool(args);
  // Started by the publisher in a Remote Desktop session to say what dragged files are over there.
  if (has(L"--drop-probe")) return media::RunDropProbe();
  // Started by the publisher in a Remote Desktop session when a drag left the viewer's picture.
  if (has(L"--drag-catch")) return media::RunDragCatch(args);
  if (has(L"--publisher")) {
    auto event = [&](const wchar_t *flag) {
      std::wstring handle = after(flag);
      return handle.empty() ? nullptr : reinterpret_cast<HANDLE>(static_cast<uintptr_t>(std::stoull(handle)));
    };
    return RunPublisher(event(L"--stop-event"), event(L"--retire-event"), event(L"--rdp-event"), event(L"--handback-event"));
  }
  Print("usage: lobehub-remote-control --install <request> | --uninstall | --service | --publisher | --version\n");
  return 2;
}
