#pragma once

#include <memory>
#include <mutex>

#include "stream/Desktop.h"

namespace lobe::media {

// This PC's primary display through the capture and encoder shared with the Electron addon
// (packages/electron-win-stream: Windows.Graphics.Capture, D3D11 scaling, a Media Foundation H.264
// encoder, hardware first), its sound (WASAPI loopback to Opus) and its clipboard.
class WindowsDesktop : public stream::DesktopPlatform {
 public:
  // `rdp` is this PC's Remote Desktop, when the publisher may offer it; it outlives this.
  explicit WindowsDesktop(stream::RdpHost *rdp = nullptr);
  ~WindowsDesktop() override;
  stream::DisplayInfo MainDisplay() override;
  std::optional<stream::CursorShape> CurrentCursor() override;
  std::unique_ptr<stream::Capture> OpenDisplay(const stream::CaptureOptions &options,
                                               std::function<void(stream::EncodedFrame &&)> frames,
                                               std::function<void(std::string)> stopped, std::string &error) override;
  std::unique_ptr<stream::AudioCapture> OpenAudio(stream::AudioPackets packets, std::string &error) override;
  // Made on first use: a program that never syncs a clipboard runs no clipboard thread.
  stream::Pasteboard *Clipboard() override;
  // Made on first use, as the clipboard.
  stream::FileHost *Files() override;
  stream::RdpHost *Rdp() override { return rdp_; }

 private:
  stream::RdpHost *rdp_;
  std::once_flag clipboardOnce_;
  std::unique_ptr<stream::Pasteboard> clipboard_;
  std::once_flag filesOnce_;
  std::unique_ptr<stream::FileHost> files_;
};

}  // namespace lobe::media
