#pragma once

#include <cstdint>
#include <functional>
#include <memory>
#include <optional>
#include <string>

#include "H264.h"
#include "stream/Policy.h"

namespace lobe::stream {

struct EncodedFrame {
  AvccAccessUnit unit;
  double captureUs = 0;
  double encodedUs = 0;
  int width = 0;
  int height = 0;
};

struct CaptureOptions {
  int width = 0;
  int height = 0;
  int frameRate = 60;
  uint32_t bitrate = 0;
};

// The pointer's look, which the viewer draws itself: sizes and hotspot in points of the display.
struct CursorShape {
  // Stable for the same picture, so a viewer that has it is sent only the id.
  std::string id;
  std::string pngBase64;
  double width = 0;
  double height = 0;
  double hotX = 0;
  double hotY = 0;
};

// A running capture of the display: picture, encoder and all.
class Capture {
 public:
  virtual ~Capture() = default;
  virtual void RequestKeyframe() = 0;
  virtual void SetBitrate(uint32_t bitrate) = 0;
  // Stops it; no frame arrives after it returns.
  virtual void Close() = 0;
};

// What a desktop session needs from this PC. Frames arrive on capture threads; `stopped` once,
// when capture ends on its own.
class DesktopPlatform {
 public:
  virtual ~DesktopPlatform() = default;
  virtual DisplayInfo MainDisplay() = 0;
  // Null with `error` set when the display cannot be captured.
  // The pointer as it looks now; nothing while it is hidden or cannot be read. Any thread.
  virtual std::optional<CursorShape> CurrentCursor() { return std::nullopt; }
  virtual std::unique_ptr<Capture> OpenDisplay(const CaptureOptions &options, std::function<void(EncodedFrame &&)> frames,
                                               std::function<void(std::string)> stopped, std::string &error) = 0;
};

}  // namespace lobe::stream
