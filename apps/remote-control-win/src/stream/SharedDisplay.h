#pragma once

#include <memory>
#include <mutex>
#include <optional>
#include <vector>

#include "stream/Desktop.h"

namespace lobe::stream {

// One capture of the display for every session that streams it. Windows lets a process duplicate an
// output once, so a second viewer opening its own capture would get nothing: each open joins the
// running capture instead and gets its frames from then on, starting with a keyframe. The encoder
// runs at the lowest bitrate any viewer asked for; a viewer opening at another size moves everyone
// to it (each viewer is told the new size with the next frame). The capture stops with its last
// viewer, and when it stops on its own every viewer is told.
class SharedDisplay : public DesktopPlatform {
 public:
  explicit SharedDisplay(DesktopPlatform &platform);
  ~SharedDisplay() override;

  DisplayInfo MainDisplay() override;
  std::optional<CursorShape> CurrentCursor() override;
  // Each session opens its own: the PC's sound can be captured any number of times.
  std::unique_ptr<AudioCapture> OpenAudio(AudioPackets packets, std::string &error) override;
  Pasteboard *Clipboard() override;
  FileHost *Files() override;
  RdpHost *Rdp() override;
  std::unique_ptr<Capture> OpenDisplay(const CaptureOptions &options, std::function<void(EncodedFrame &&)> frames,
                                       std::function<void(std::string)> stopped, std::string &error) override;

 private:
  struct Viewer {
    std::function<void(EncodedFrame &&)> frames;
    std::function<void(std::string)> stopped;
    uint32_t bitrate = 0;
  };
  class Subscription;
  struct Shared;

  std::shared_ptr<Shared> shared_;
};

}  // namespace lobe::stream
