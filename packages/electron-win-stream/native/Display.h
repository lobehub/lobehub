#pragma once

namespace lobe {

struct MainDisplayInfo {
  // Global position and size in points (pixels at 100% scaling).
  double x = 0;
  double y = 0;
  double width = 0;
  double height = 0;
  // Native pixels of the current mode.
  int pixelWidth = 0;
  int pixelHeight = 0;
};

MainDisplayInfo MainDisplay();

// Whether the input desktop is not the user's: the lock screen, a UAC prompt, Ctrl+Alt+Del.
bool ScreenLocked();

// Keeps the display on and the system awake for a viewer, as a person at the PC would.
bool DeclareUserActivity();

}  // namespace lobe
