#include "media/DropTool.h"

#include <shlobj.h>

#include <algorithm>
#include <atomic>
#include <cstring>
#include <cwchar>
#include <thread>

namespace lobe::media {

using Microsoft::WRL::ComPtr;

namespace {

// How the drag goes, as lobehub-drop does it on a Mac (packages/mac-media/tools/DropHelper.mm): an
// invisible panel under the point takes a synthetic press, the drag starts from it, the panel hides
// so the drag finds the window below, the pointer wiggles so that window sees the drag arrive, and
// the button is let go over it. A real press keeps OLE's drag loop as it is for any drag (mouse
// capture, button state in DragOver), and the press never reaches the target as a click.
constexpr int kPanelSize = 32;
constexpr UINT kPressTimer = 1;
constexpr UINT kPressTimeoutTimer = 2;
constexpr UINT kDropTimeoutTimer = 3;
constexpr UINT kPressDelayMs = 150;
constexpr UINT kPressTimeoutMs = 1000;
constexpr UINT kDropTimeoutMs = 8000;
// Explorer copies on a thread of its own and may still read the data object after the drop: the
// tool stays this long before it ends.
constexpr DWORD kLingerMs = 30000;

std::wstring Wide(const std::string &utf8) {
  if (utf8.empty()) return {};
  int size = MultiByteToWideChar(CP_UTF8, 0, utf8.data(), static_cast<int>(utf8.size()), nullptr, 0);
  std::wstring out(static_cast<size_t>(size), L'\0');
  MultiByteToWideChar(CP_UTF8, 0, utf8.data(), static_cast<int>(utf8.size()), out.data(), size);
  return out;
}

// SendInput's absolute coordinates over the whole virtual screen, for a pixel of it.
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

void LeftButton(bool down) {
  INPUT input{};
  input.type = INPUT_MOUSE;
  input.mi.dwFlags = down ? MOUSEEVENTF_LEFTDOWN : MOUSEEVENTF_LEFTUP;
  SendInput(1, &input, sizeof(input));
}

class DropSource : public IDropSource {
 public:
  HRESULT STDMETHODCALLTYPE QueryInterface(REFIID iid, void **out) override {
    if (iid == IID_IUnknown || iid == IID_IDropSource) {
      *out = static_cast<IDropSource *>(this);
      AddRef();
      return S_OK;
    }
    *out = nullptr;
    return E_NOINTERFACE;
  }
  // Lives on the stack for the one DoDragDrop call.
  ULONG STDMETHODCALLTYPE AddRef() override { return ++references_; }
  ULONG STDMETHODCALLTYPE Release() override { return --references_; }
  HRESULT STDMETHODCALLTYPE QueryContinueDrag(BOOL escape, DWORD keys) override {
    if (escape || GetTickCount64() > deadline_) return DRAGDROP_S_CANCEL;
    return keys & MK_LBUTTON ? S_OK : DRAGDROP_S_DROP;
  }
  HRESULT STDMETHODCALLTYPE GiveFeedback(DWORD) override { return DRAGDROP_S_USEDEFAULTCURSORS; }

 private:
  std::atomic<ULONG> references_{1};
  ULONGLONG deadline_ = GetTickCount64() + kDropTimeoutMs;
};

struct Drag {
  POINT target{};
  ComPtr<IDataObject> data;
  bool pressed = false;
  bool finished = false;
  bool dropped = false;
  int code = 3;
  std::thread mover;
};

Drag *drag = nullptr;

void Finish(int code) {
  if (drag->finished) return;
  drag->finished = true;
  drag->code = code;
  PostQuitMessage(0);
}

LRESULT CALLBACK PanelProc(HWND window, UINT message, WPARAM wParam, LPARAM lParam) {
  switch (message) {
    case WM_MOUSEACTIVATE:
      // The press must not take the focus from the window the files are dropped into.
      return MA_NOACTIVATE;
    case WM_TIMER:
      KillTimer(window, wParam);
      if (wParam == kPressTimer) {
        MoveTo(drag->target);
        Sleep(20);
        LeftButton(true);
        SetTimer(window, kPressTimeoutTimer, kPressTimeoutMs, nullptr);
      } else if (wParam == kPressTimeoutTimer && !drag->pressed) {
        // Another window took the press: let it go there rather than leave the button held.
        LeftButton(false);
        Finish(3);
      } else if (wParam == kDropTimeoutTimer) {
        Finish(3);
      }
      return 0;
    case WM_LBUTTONDOWN: {
      if (drag->pressed) return 0;
      drag->pressed = true;
      // Hidden before the drag starts, so the drag finds what is under it.
      ShowWindow(window, SW_HIDE);
      POINT target = drag->target;
      drag->mover = std::thread([target] {
        // Away and back, so the window there gets DragEnter and DragOver at the point itself.
        const LONG steps[][2] = {{12, 12}, {6, 6}, {2, 2}, {0, 0}, {0, 0}};
        for (const auto &step : steps) {
          Sleep(50);
          MoveTo({target.x + step[0], target.y + step[1]});
        }
        Sleep(200);
        LeftButton(false);
      });
      DropSource source;
      DWORD effect = DROPEFFECT_NONE;
      // Copy only: Explorer on the same drive would otherwise move the file out of Downloads.
      HRESULT result = DoDragDrop(drag->data.Get(), &source, DROPEFFECT_COPY, &effect);
      drag->dropped = result == DRAGDROP_S_DROP && (effect & DROPEFFECT_COPY) != 0;
      Finish(drag->dropped ? 0 : 1);
      return 0;
    }
    default:
      return DefWindowProcW(window, message, wParam, lParam);
  }
}

std::vector<std::wstring> ReadPaths() {
  std::string input;
  HANDLE in = GetStdHandle(STD_INPUT_HANDLE);
  char buffer[4096];
  DWORD read = 0;
  while (in && in != INVALID_HANDLE_VALUE && ReadFile(in, buffer, sizeof(buffer), &read, nullptr) && read > 0) input.append(buffer, read);
  std::vector<std::wstring> paths;
  size_t start = 0;
  while (start < input.size()) {
    size_t end = input.find('\n', start);
    if (end == std::string::npos) end = input.size();
    std::string line = input.substr(start, end - start);
    if (!line.empty() && line.back() == '\r') line.pop_back();
    if (!line.empty()) paths.push_back(Wide(line));
    start = end + 1;
  }
  return paths;
}

void Answer(bool dropped) {
  const char *line = dropped ? "{\"dropped\":true}\n" : "{\"dropped\":false}\n";
  DWORD written = 0;
  WriteFile(GetStdHandle(STD_OUTPUT_HANDLE), line, static_cast<DWORD>(strlen(line)), &written, nullptr);
  FlushFileBuffers(GetStdHandle(STD_OUTPUT_HANDLE));
}

bool Coordinate(const std::wstring &text, LONG &out) {
  wchar_t *end = nullptr;
  long value = wcstol(text.c_str(), &end, 10);
  if (text.empty() || *end != L'\0' || value < -100000 || value > 100000) return false;
  out = value;
  return true;
}

}  // namespace

ComPtr<IDataObject> FilesDataObject(const std::vector<std::wstring> &paths, std::string &error) {
  if (paths.empty()) {
    error = "no files";
    return nullptr;
  }
  std::vector<PIDLIST_ABSOLUTE> items;
  auto release = [&] {
    for (auto item : items) ILFree(item);
  };
  for (const auto &path : paths) {
    PIDLIST_ABSOLUTE item = nullptr;
    if (FAILED(SHParseDisplayName(path.c_str(), nullptr, &item, 0, nullptr))) {
      release();
      error = "no such file";
      return nullptr;
    }
    items.push_back(item);
  }
  PIDLIST_ABSOLUTE folder = ILClone(items[0]);
  ILRemoveLastID(folder);
  std::vector<PCUITEMID_CHILD> children;
  for (auto item : items) {
    if (!ILIsParent(folder, item, TRUE)) {
      ILFree(folder);
      release();
      error = "files of more than one folder";
      return nullptr;
    }
    children.push_back(ILFindLastID(item));
  }
  // The shell's own data object, as Explorer's drags carry: the ID list, CF_HDROP and file names.
  ComPtr<IDataObject> data;
  HRESULT result = SHCreateDataObject(folder, static_cast<UINT>(children.size()), children.data(), nullptr, IID_PPV_ARGS(&data));
  ILFree(folder);
  release();
  if (FAILED(result)) {
    error = "SHCreateDataObject failed";
    return nullptr;
  }
  return data;
}

ComPtr<IDataObject> HDropDataObject(const std::vector<std::wstring> &paths, std::string &error) {
  if (paths.empty()) {
    error = "no files";
    return nullptr;
  }
  for (const auto &path : paths) {
    if (GetFileAttributesW(path.c_str()) == INVALID_FILE_ATTRIBUTES) {
      error = "no such file";
      return nullptr;
    }
  }
  // DROPFILES, then each path and its terminator, then one more terminator.
  size_t chars = 1;
  for (const auto &path : paths) chars += path.size() + 1;
  HGLOBAL memory = GlobalAlloc(GMEM_MOVEABLE | GMEM_ZEROINIT, sizeof(DROPFILES) + chars * sizeof(wchar_t));
  if (!memory) {
    error = "out of memory";
    return nullptr;
  }
  auto *drop = static_cast<DROPFILES *>(GlobalLock(memory));
  drop->pFiles = sizeof(DROPFILES);
  drop->fWide = TRUE;
  auto *out = reinterpret_cast<wchar_t *>(reinterpret_cast<uint8_t *>(drop) + sizeof(DROPFILES));
  for (const auto &path : paths) {
    memcpy(out, path.c_str(), path.size() * sizeof(wchar_t));
    out += path.size() + 1;
  }
  GlobalUnlock(memory);
  // The shell's data object with no items takes any format set on it, as a drag source needs.
  ComPtr<IDataObject> data;
  if (FAILED(SHCreateDataObject(nullptr, 0, nullptr, nullptr, IID_PPV_ARGS(&data)))) {
    GlobalFree(memory);
    error = "SHCreateDataObject failed";
    return nullptr;
  }
  FORMATETC format{CF_HDROP, nullptr, DVASPECT_CONTENT, -1, TYMED_HGLOBAL};
  STGMEDIUM medium{};
  medium.tymed = TYMED_HGLOBAL;
  medium.hGlobal = memory;
  if (FAILED(data->SetData(&format, &medium, TRUE))) {
    GlobalFree(memory);
    error = "SetData failed";
    return nullptr;
  }
  return data;
}

int RunDropTool(const std::vector<std::wstring> &args) {
  auto flag = std::find(args.begin(), args.end(), L"--drop");
  Drag state;
  if (flag == args.end() || args.end() - flag < 3 || !Coordinate(*(flag + 1), state.target.x) || !Coordinate(*(flag + 2), state.target.y)) {
    Answer(false);
    return 2;
  }
  auto paths = ReadPaths();
  SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
  if (FAILED(OleInitialize(nullptr))) {
    Answer(false);
    return 3;
  }
  std::string error;
  state.data = FilesDataObject(paths, error);
  if (!state.data) state.data = HDropDataObject(paths, error);
  if (!state.data) {
    Answer(false);
    OleUninitialize();
    return 2;
  }
  drag = &state;
  HINSTANCE instance = GetModuleHandleW(nullptr);
  WNDCLASSW kind{};
  kind.lpfnWndProc = PanelProc;
  kind.hInstance = instance;
  kind.hCursor = LoadCursorW(nullptr, IDC_ARROW);
  kind.lpszClassName = L"LobeHubDropPanel";
  RegisterClassW(&kind);
  // Nearly transparent rather than fully: a layered window with nothing drawn lets presses through.
  HWND panel = CreateWindowExW(WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE | WS_EX_LAYERED, kind.lpszClassName, L"", WS_POPUP,
                               state.target.x - kPanelSize / 2, state.target.y - kPanelSize / 2, kPanelSize, kPanelSize, nullptr,
                               nullptr, instance, nullptr);
  if (!panel) {
    Answer(false);
    state.data.Reset();
    OleUninitialize();
    return 3;
  }
  SetLayeredWindowAttributes(panel, 0, 1, LWA_ALPHA);
  ShowWindow(panel, SW_SHOWNOACTIVATE);
  SetTimer(panel, kPressTimer, kPressDelayMs, nullptr);
  SetTimer(panel, kDropTimeoutTimer, kDropTimeoutMs, nullptr);
  MSG message;
  while (GetMessageW(&message, nullptr, 0, 0) > 0) {
    TranslateMessage(&message);
    DispatchMessageW(&message);
  }
  if (state.mover.joinable()) state.mover.join();
  Answer(state.dropped);
  if (state.dropped) {
    ULONGLONG until = GetTickCount64() + kLingerMs;
    for (ULONGLONG now = GetTickCount64(); now < until; now = GetTickCount64()) {
      MsgWaitForMultipleObjects(0, nullptr, FALSE, static_cast<DWORD>(until - now), QS_ALLINPUT);
      while (PeekMessageW(&message, nullptr, 0, 0, PM_REMOVE)) DispatchMessageW(&message);
    }
  }
  DestroyWindow(panel);
  state.data.Reset();
  drag = nullptr;
  OleUninitialize();
  return state.code;
}

}  // namespace lobe::media
