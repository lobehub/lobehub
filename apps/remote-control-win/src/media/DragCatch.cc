#include "media/DragCatch.h"

#include <windows.h>
#include <ole2.h>
#include <shellapi.h>
#include <shlobj.h>

#include <algorithm>
#include <cstdio>
#include <nlohmann/json.hpp>

namespace lobe::media {
namespace {

using nlohmann::json;

// Long enough for the pointer nudge to reach the drag loop, short enough that a plain press that left
// the picture (selecting text, moving a window) costs the viewer nothing it notices.
constexpr ULONGLONG kWaitForDragMs = 1500;
constexpr int kCatcherSize = 64;
constexpr UINT kNudgeTimer = 1;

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

void MoveTo(POINT point) {
  int left = GetSystemMetrics(SM_XVIRTUALSCREEN);
  int top = GetSystemMetrics(SM_YVIRTUALSCREEN);
  int width = std::max(2, GetSystemMetrics(SM_CXVIRTUALSCREEN));
  int height = std::max(2, GetSystemMetrics(SM_CYVIRTUALSCREEN));
  INPUT input{};
  input.type = INPUT_MOUSE;
  input.mi.dx = MulDiv(point.x - left, 65535, width - 1);
  input.mi.dy = MulDiv(point.y - top, 65535, height - 1);
  input.mi.dwFlags = MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK;
  SendInput(1, &input, sizeof(input));
}

void PressEscape() {
  INPUT keys[2]{};
  keys[0].type = keys[1].type = INPUT_KEYBOARD;
  keys[0].ki.wVk = keys[1].ki.wVk = VK_ESCAPE;
  keys[1].ki.dwFlags = KEYEVENTF_KEYUP;
  SendInput(2, keys, sizeof(INPUT));
}

// Takes part in the drag only to read what it carries: it never accepts a drop.
class Catcher : public IDropTarget {
 public:
  HRESULT STDMETHODCALLTYPE QueryInterface(REFIID iid, void **out) override {
    if (iid == IID_IUnknown || iid == IID_IDropTarget) {
      *out = static_cast<IDropTarget *>(this);
      AddRef();
      return S_OK;
    }
    *out = nullptr;
    return E_NOINTERFACE;
  }
  ULONG STDMETHODCALLTYPE AddRef() override { return ++references_; }
  ULONG STDMETHODCALLTYPE Release() override { return --references_; }

  HRESULT STDMETHODCALLTYPE DragEnter(IDataObject *data, DWORD, POINTL, DWORD *effect) override {
    *effect = DROPEFFECT_NONE;
    FORMATETC format{CF_HDROP, nullptr, DVASPECT_CONTENT, -1, TYMED_HGLOBAL};
    STGMEDIUM medium{};
    if (data && SUCCEEDED(data->GetData(&format, &medium))) {
      auto drop = static_cast<HDROP>(GlobalLock(medium.hGlobal));
      if (drop) {
        UINT count = DragQueryFileW(drop, 0xFFFFFFFF, nullptr, 0);
        for (UINT i = 0; i < count; i++) {
          UINT length = DragQueryFileW(drop, i, nullptr, 0);
          std::wstring path(length + 1, L'\0');
          DragQueryFileW(drop, i, path.data(), length + 1);
          path.resize(length);
          paths.push_back(path);
        }
        GlobalUnlock(medium.hGlobal);
      }
      ReleaseStgMedium(&medium);
    }
    arrived = true;
    PostQuitMessage(0);
    return S_OK;
  }
  HRESULT STDMETHODCALLTYPE DragOver(DWORD, POINTL, DWORD *effect) override {
    *effect = DROPEFFECT_NONE;
    return S_OK;
  }
  HRESULT STDMETHODCALLTYPE DragLeave() override { return S_OK; }
  HRESULT STDMETHODCALLTYPE Drop(IDataObject *, DWORD, POINTL, DWORD *effect) override {
    *effect = DROPEFFECT_NONE;
    return S_OK;
  }

  std::vector<std::wstring> paths;
  bool arrived = false;

 private:
  ULONG references_ = 1;
};

POINT g_point{};
int g_nudge = 0;

LRESULT CALLBACK CatcherProc(HWND window, UINT message, WPARAM wparam, LPARAM lparam) {
  if (message == WM_TIMER && wparam == kNudgeTimer) {
    // OLE's drag loop only looks for a target when the pointer moves: wiggle it inside the catcher.
    g_nudge++;
    MoveTo(POINT{g_point.x + (g_nudge % 2 ? 2 : -2), g_point.y + (g_nudge % 3 ? 1 : -1)});
    return 0;
  }
  return DefWindowProcW(window, message, wparam, lparam);
}

uint64_t SizeOf(const std::wstring &path, bool &folder) {
  WIN32_FILE_ATTRIBUTE_DATA facts{};
  if (!GetFileAttributesExW(path.c_str(), GetFileExInfoStandard, &facts)) return 0;
  folder = (facts.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) != 0;
  return folder ? 0 : (uint64_t(facts.nFileSizeHigh) << 32) | facts.nFileSizeLow;
}

std::wstring NameOf(const std::wstring &path) {
  auto slash = path.find_last_of(L"\\/");
  return slash == std::wstring::npos ? path : path.substr(slash + 1);
}

}  // namespace

bool IsCaughtName(const std::string &name) {
  if (name.empty() || name.size() > 1024 || name == "." || name == "..") return false;
  return name.find_first_of("/\\:") == std::string::npos &&
         std::none_of(name.begin(), name.end(), [](char c) { return static_cast<unsigned char>(c) < 0x20; });
}

std::string CaughtLine(const std::vector<CaughtFile> &files) {
  json list = json::array();
  for (const auto &file : files) list.push_back({{"name", file.name}, {"size", file.size}, {"folder", file.folder}});
  return json{{"files", list}}.dump() + "\n";
}

std::string CopiedLine(bool copied, const std::string &error) {
  json line = {{"copied", copied}};
  if (!copied && !error.empty()) line["error"] = error;
  return line.dump() + "\n";
}

int RunDragCatch(const std::vector<std::wstring> &args) {
  auto flag = std::find(args.begin(), args.end(), L"--drag-catch");
  if (flag == args.end() || args.end() - flag < 4) return 2;
  wchar_t *end = nullptr;
  long x = wcstol(flag[1].c_str(), &end, 10);
  long y = wcstol(flag[2].c_str(), &end, 10);
  std::wstring into = flag[3];
  if (into.empty()) return 2;
  // Physical pixels, as the viewer's point and SendInput are.
  SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
  if (FAILED(OleInitialize(nullptr))) return 2;
  g_point = POINT{x, y};

  WNDCLASSW type{};
  type.lpfnWndProc = CatcherProc;
  type.hInstance = GetModuleHandleW(nullptr);
  type.lpszClassName = L"LobeHubDragCatcher";
  RegisterClassW(&type);
  // Topmost, never activated, almost fully transparent (a fully transparent layered window is skipped
  // by hit testing, and so by the drag loop).
  HWND window = CreateWindowExW(WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_LAYERED | WS_EX_NOACTIVATE, type.lpszClassName, L"",
                                WS_POPUP, x - kCatcherSize / 2, y - kCatcherSize / 2, kCatcherSize, kCatcherSize, nullptr,
                                nullptr, type.hInstance, nullptr);
  if (!window) return 2;
  SetLayeredWindowAttributes(window, 0, 1, LWA_ALPHA);
  Catcher catcher;
  RegisterDragDrop(window, &catcher);
  ShowWindow(window, SW_SHOWNOACTIVATE);
  SetTimer(window, kNudgeTimer, 40, nullptr);
  MoveTo(g_point);

  ULONGLONG until = GetTickCount64() + kWaitForDragMs;
  MSG message;
  while (!catcher.arrived) {
    ULONGLONG now = GetTickCount64();
    if (now >= until) break;
    if (MsgWaitForMultipleObjects(0, nullptr, FALSE, static_cast<DWORD>(until - now), QS_ALLINPUT) != WAIT_OBJECT_0) continue;
    while (PeekMessageW(&message, nullptr, 0, 0, PM_REMOVE)) {
      if (message.message == WM_QUIT) break;
      TranslateMessage(&message);
      DispatchMessageW(&message);
    }
  }
  KillTimer(window, kNudgeTimer);
  // The drag on Windows ends here; the viewer's drag on the Mac carries on with the files.
  if (catcher.arrived) PressEscape();
  RevokeDragDrop(window);
  DestroyWindow(window);

  std::vector<CaughtFile> files;
  std::vector<std::wstring> sources;
  for (const auto &path : catcher.paths) {
    CaughtFile file;
    file.name = Narrow(NameOf(path));
    if (!IsCaughtName(file.name)) continue;
    file.size = SizeOf(path, file.folder);
    files.push_back(file);
    sources.push_back(path);
  }
  std::string first = CaughtLine(files);
  std::fwrite(first.data(), 1, first.size(), stdout);
  std::fflush(stdout);
  if (files.empty()) {
    OleUninitialize();
    return 1;
  }

  // Copies, never moves: the files stay on Windows. The shell copies folders whole, without asking.
  SHCreateDirectoryExW(nullptr, into.c_str(), nullptr);
  std::wstring from;
  for (const auto &source : sources) from += source + L'\0';
  from += L'\0';
  std::wstring to = into + L'\0';
  SHFILEOPSTRUCTW operation{};
  operation.wFunc = FO_COPY;
  operation.pFrom = from.c_str();
  operation.pTo = to.c_str();
  operation.fFlags = FOF_NO_UI;
  int result = SHFileOperationW(&operation);
  bool copied = result == 0 && !operation.fAnyOperationsAborted;
  std::string second = CopiedLine(copied, copied ? "" : "Windows could not copy the files (" + std::to_string(result) + ").");
  std::fwrite(second.data(), 1, second.size(), stdout);
  std::fflush(stdout);
  OleUninitialize();
  return copied ? 0 : 1;
}

}  // namespace lobe::media
