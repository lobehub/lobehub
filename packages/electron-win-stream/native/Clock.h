#pragma once

#include <windows.h>

namespace lobe {

// Microseconds on the QueryPerformanceCounter clock, which Windows.Graphics.Capture stamps frames
// with (SystemRelativeTime), so capture and encode times compare directly.
inline double NowUs() {
  static const double ticksPerUs = [] {
    LARGE_INTEGER frequency;
    QueryPerformanceFrequency(&frequency);
    return static_cast<double>(frequency.QuadPart) / 1e6;
  }();
  LARGE_INTEGER now;
  QueryPerformanceCounter(&now);
  return static_cast<double>(now.QuadPart) / ticksPerUs;
}

}  // namespace lobe
