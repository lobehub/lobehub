#include "OpaqueBounds.h"

#include <algorithm>

namespace lobe {

namespace {

// Grows [start, start + length) to an even length inside [0, limit), or drops its last pixel when it
// spans the whole of an odd limit.
void MakeEven(int &start, int &length, int limit) {
  if (length % 2 == 0) return;
  if (start + length < limit) {
    length++;
  } else if (start > 0) {
    start--;
    length++;
  } else {
    length--;
  }
}

}  // namespace

PixelRect OpaqueBounds(const uint8_t *bgra, size_t pitch, int width, int height, uint8_t threshold) {
  int left = width, top = height, right = -1, bottom = -1;
  for (int y = 0; y < height; y++) {
    const uint8_t *row = bgra + static_cast<size_t>(y) * pitch;
    int first = -1, last = -1;
    for (int x = 0; x < width; x++) {
      if (row[x * 4 + 3] > threshold) {
        if (first < 0) first = x;
        last = x;
      }
    }
    if (first < 0) continue;
    left = std::min(left, first);
    right = std::max(right, last);
    top = std::min(top, y);
    bottom = y;
  }
  if (right < 0) return {};
  PixelRect rect{left, top, right - left + 1, bottom - top + 1};
  MakeEven(rect.x, rect.width, width);
  MakeEven(rect.y, rect.height, height);
  return rect;
}

}  // namespace lobe
