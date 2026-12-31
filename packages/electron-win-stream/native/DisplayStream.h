#pragma once

#include <cstdint>
#include <functional>
#include <memory>
#include <string>
#include <vector>

#include "H264.h"

namespace lobe {

struct DisplayStreamOptions {
  int width = 0;
  int height = 0;
  int frameRate = 60;
  uint32_t bitrate = 8'000'000;
  // Whether the pointer is drawn into the picture; a viewer that draws it itself turns this off.
  bool cursor = true;
  // Desktop Duplication instead of Windows.Graphics.Capture: what works as SYSTEM in the user's
  // session. It never draws the pointer and shows no capture border.
  bool duplication = false;
  // A window (its HWND) instead of the display, through Windows.Graphics.Capture without the capture
  // border. The picture is the window's size, at most width × height (0: up to 3840 × 2160), and
  // follows it when the window changes size; frames say their size. Closing the window stops it.
  uint64_t window = 0;
  // A window (a menu, a tooltip) whose see-through part is left out: the picture is what it draws,
  // at its own pixels, and frames say where in the window that starts. Nothing drawn, no frame.
  bool trim = false;
};

struct VideoFrameOut {
  AvccAccessUnit unit;
  // Where the picture starts in the window, in its pixels (a trimmed window; otherwise 0).
  int offsetX = 0;
  int offsetY = 0;
  double captureUs = 0;
  double encodedUs = 0;
  int width = 0;
  int height = 0;
};

struct DisplayStreamStats {
  uint64_t encoderDropped = 0;
  uint64_t queueDropped = 0;
  std::string encoder;
  bool hardware = false;
};

// Returns false when the frame could not be delivered: it is counted and a keyframe follows.
using FrameSink = std::function<bool(VideoFrameOut &&)>;
// Events as JSON, as electron-mac-stream sends them: {"type":"stopped","message":...}.
using EventSink = std::function<void(std::string &&)>;

class DisplayStreamImpl;

// The primary display (or one window) through Windows.Graphics.Capture, scaled to width × height by the D3D11
// video processor into NV12 and encoded to H.264 by a Media Foundation encoder: the first hardware
// one that produces output, else Microsoft's software encoder. Sinks run on capture or encoder
// threads. Idle frames are skipped; a requested keyframe re-encodes the last frame when the screen
// does not change.
class DisplayStream {
 public:
  // Throws std::runtime_error when capture or every encoder fails to start.
  DisplayStream(const DisplayStreamOptions &options, FrameSink frames, EventSink events);
  ~DisplayStream();

  void RequestKeyframe();
  void SetBitrate(uint32_t bitrate);
  DisplayStreamStats Stats() const;
  void Close();

 private:
  std::unique_ptr<DisplayStreamImpl> impl_;
};

}  // namespace lobe
