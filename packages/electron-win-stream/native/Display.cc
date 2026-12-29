#include "Display.h"

#include <windows.h>
#include <shellscalingapi.h>

#include <cwchar>

namespace lobe {

MainDisplayInfo MainDisplay() {
  MainDisplayInfo info;
  HMONITOR monitor = MonitorFromPoint(POINT{0, 0}, MONITOR_DEFAULTTOPRIMARY);
  MONITORINFOEXW monitorInfo{};
  monitorInfo.cbSize = sizeof(monitorInfo);
  if (!GetMonitorInfoW(monitor, &monitorInfo)) return info;

  // The mode's own pixels, whatever DPI awareness this process has.
  DEVMODEW mode{};
  mode.dmSize = sizeof(mode);
  if (EnumDisplaySettingsW(monitorInfo.szDevice, ENUM_CURRENT_SETTINGS, &mode)) {
    info.pixelWidth = static_cast<int>(mode.dmPelsWidth);
    info.pixelHeight = static_cast<int>(mode.dmPelsHeight);
  } else {
    info.pixelWidth = monitorInfo.rcMonitor.right - monitorInfo.rcMonitor.left;
    info.pixelHeight = monitorInfo.rcMonitor.bottom - monitorInfo.rcMonitor.top;
  }

  UINT dpiX = USER_DEFAULT_SCREEN_DPI;
  UINT dpiY = USER_DEFAULT_SCREEN_DPI;
  if (FAILED(GetDpiForMonitor(monitor, MDT_EFFECTIVE_DPI, &dpiX, &dpiY)) || dpiX == 0) {
    dpiX = USER_DEFAULT_SCREEN_DPI;
  }
  double scale = static_cast<double>(dpiX) / USER_DEFAULT_SCREEN_DPI;
  info.width = info.pixelWidth / scale;
  info.height = info.pixelHeight / scale;
  return info;
}

bool ScreenLocked() {
  HDESK desktop = OpenInputDesktop(0, FALSE, DESKTOP_READOBJECTS);
  // The secure desktop (lock screen, UAC, Ctrl+Alt+Del) cannot be opened from the user's session.
  if (!desktop) return true;
  wchar_t name[64] = {};
  DWORD needed = 0;
  bool isDefault = GetUserObjectInformationW(desktop, UOI_NAME, name, sizeof(name), &needed) &&
                   _wcsicmp(name, L"Default") == 0;
  CloseDesktop(desktop);
  return !isDefault;
}

bool DeclareUserActivity() {
  SetThreadExecutionState(ES_DISPLAY_REQUIRED | ES_SYSTEM_REQUIRED);
  return true;
}

}  // namespace lobe
