#pragma once

#include <cstddef>
#include <cstdint>

namespace lobe {

struct PixelRect {
  int x = 0;
  int y = 0;
  int width = 0;
  int height = 0;
  bool empty() const { return width <= 0 || height <= 0; }
};

// The smallest rectangle holding every pixel of a BGRA picture (rows `pitch` bytes apart) whose alpha
// is above `threshold` (a menu's shadow, partly see-through, stays out): the part of a menu or tooltip window that is not see-through (Windows 11 sizes
// them larger than what they draw, and a video picture has no transparency). Empty when nothing is
// drawn. Its sides are made even within the picture, as NV12 needs.
PixelRect OpaqueBounds(const uint8_t *bgra, size_t pitch, int width, int height, uint8_t threshold = 160);

}  // namespace lobe
