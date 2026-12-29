#pragma once

#include <windows.h>
#include <d3d11.h>
#include <dxgi1_5.h>
#include <wrl/client.h>

#include <functional>
#include <optional>
#include <string>

namespace lobe {

// The primary display through DXGI Desktop Duplication: what a SYSTEM process in the user's session
// can capture, where Windows.Graphics.Capture cannot be activated. The pointer is not in the picture.
class DesktopDuplication {
 public:
  enum class Result { Frame, Timeout, Lost, Failed };

  // The adapter the primary display is on: duplication only works on a device there.
  static std::optional<LUID> PrimaryAdapter();

  DesktopDuplication() = default;
  DesktopDuplication(const DesktopDuplication &) = delete;
  DesktopDuplication &operator=(const DesktopDuplication &) = delete;
  ~DesktopDuplication() {
    if (desktop_) CloseDesktop(desktop_);
  }

  bool Open(ID3D11Device *device, std::string &error);
  // Waits up to `timeoutMs` for a new picture and hands it over, still acquired, with its capture time
  // in microseconds on the QueryPerformanceCounter clock. Lost: the mode or the desktop changed;
  // Open again.
  Result Next(unsigned timeoutMs, const std::function<void(ID3D11Texture2D *, double)> &onFrame);
  void Close();

 private:
  Microsoft::WRL::ComPtr<IDXGIOutputDuplication> duplication_;
  // The input desktop the capturing thread was last attached to (closed when it moves on).
  HDESK desktop_ = nullptr;
};

}  // namespace lobe
