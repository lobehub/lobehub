#pragma once

#import <CoreGraphics/CoreGraphics.h>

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

enum class WindowAction { Close, Minimize, Zoom };

/** Moves and resizes a window through accessibility; `frame` in global points, origin top left. */
bool SetWindowFrame(uint32_t windowId, CGRect frame);
/** Presses its close, minimize or zoom button. */
bool PerformWindowAction(uint32_t windowId, WindowAction action);

}  // namespace lobestream
