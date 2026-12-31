#pragma once

#include <cstdint>
#include <functional>
#include <memory>
#include <optional>
#include <string>

#include <vector>

#include "H264.h"
#include "stream/Clipboard.h"
#include "stream/FileReceiver.h"
#include "stream/Policy.h"
#include "stream/Rdp.h"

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

// A running capture of the sound the PC plays.
class AudioCapture {
 public:
  virtual ~AudioCapture() = default;
  // Stops it; no packet arrives after it returns.
  virtual void Close() = 0;
};

// One 20 ms Opus packet (48 kHz stereo), as the Mac publisher sends them.
using AudioPackets = std::function<void(std::vector<uint8_t> &&packet, double captureUs)>;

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
  // The sound the PC plays, from now until closed; null with `error` set when it cannot be captured.
  virtual std::unique_ptr<AudioCapture> OpenAudio(AudioPackets packets, std::string &error) {
    (void)packets;
    error = "This PC's sound cannot be captured.";
    return nullptr;
  }
  // The PC's clipboard, shared by every session; null when there is none to sync.
  virtual Pasteboard *Clipboard() { return nullptr; }
  // Where dropped files go, shared by every session; null when this PC takes none.
  virtual FileHost *Files() { return nullptr; }
  // This PC's own Remote Desktop, for viewers allowed the desktop; null where it is never offered.
  virtual RdpHost *Rdp() { return nullptr; }
};

}  // namespace lobe::stream
