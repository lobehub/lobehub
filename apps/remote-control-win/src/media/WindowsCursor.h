#pragma once

#include <optional>

#include "stream/Desktop.h"

namespace lobe::media {

// The pointer as the person at the PC sees it, read with GetCursorInfo and drawn with its own
// transparency onto a PNG; cached per cursor handle. Nothing while it is hidden. Sizes are in points
// of the primary display, so the process should be per-monitor DPI aware. Any thread.
std::optional<stream::CursorShape> ReadCursor();

}  // namespace lobe::media
