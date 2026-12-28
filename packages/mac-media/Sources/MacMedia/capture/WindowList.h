#pragma once

#import <CoreGraphics/CoreGraphics.h>
#include <ApplicationServices/ApplicationServices.h>

#include <optional>
#include <string>
#include <vector>

namespace lobestream {

struct WindowInfo {
  uint32_t id = 0;
  int pid = 0;
  std::string app;
  std::string bundleId;
  std::string title;
  // Global display coordinates, in points.
  CGRect frame = CGRectZero;
  // 0 for normal windows; menus, popovers and panels sit higher.
  int layer = 0;
};

// The normal (layer 0) windows on screen that ScreenCaptureKit can capture, front to back. Needs
// Screen Recording; fills `error` and returns an empty list when they cannot be listed.
std::vector<WindowInfo> ListWindows(std::string *error);
// Where the window is now, in global points; false once it is gone.
bool WindowFrame(uint32_t windowId, CGRect *frame, std::optional<std::string> *title);
// The frontmost normal (layer 0) window under a global point, as a drop there would find it; false
// over the desktop. Cheap enough to ask while a drag moves: it reads the window server's list, not
// ScreenCaptureKit's.
bool WindowAtPoint(CGPoint point, WindowInfo *window);
// Brings the window and its app to the front so typed keys reach it. Needs Accessibility.
bool FocusWindow(uint32_t windowId);

// Every on-screen window of these processes, any layer, front to back, from the window server
// (fast, and it works while the screen is locked). No titles: they need Screen Recording.
std::vector<WindowInfo> WindowsOfProcesses(const std::vector<int> &pids);
// The process that owns a window; 0 when it is gone.
int WindowOwner(uint32_t windowId);

// Calls onChange whenever accessibility reports a window of the process created, moved, resized,
// retitled, minimized or focused. Runs on a thread of its own; Stop before releasing.
class WindowObserver {
 public:
  WindowObserver(int pid, void (^onChange)());
  ~WindowObserver();
  bool Started() const { return observer_ != nullptr; }
  void Stop();

 private:
  int pid_;
  void (^onChange_)();
  AXObserverRef observer_ = nullptr;
  AXUIElementRef app_ = nullptr;
};

enum class WindowAction { Close, Minimize, Zoom };

/** Moves and resizes a window through accessibility; `frame` in global points, origin top left. */
bool SetWindowFrame(uint32_t windowId, CGRect frame);
/** Presses its close, minimize or zoom button. */
bool PerformWindowAction(uint32_t windowId, WindowAction action);
/** Where its close, minimize and zoom buttons are together (global points, origin top left); false
 * when it has none. */
bool WindowButtonsFrame(uint32_t windowId, CGRect *frame);

}  // namespace lobestream
