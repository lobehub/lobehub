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
// Brings the window and its app to the front so typed keys reach it. Needs Accessibility.
bool FocusWindow(uint32_t windowId);

}  // namespace lobestream
