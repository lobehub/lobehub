#pragma once

#include "stream/Desktop.h"

namespace lobe::media {

// This PC's primary display through the capture and encoder shared with the Electron addon
// (packages/electron-win-stream: Windows.Graphics.Capture, D3D11 scaling, a Media Foundation H.264
// encoder, hardware first).
class WindowsDesktop : public stream::DesktopPlatform {
 public:
  stream::DisplayInfo MainDisplay() override;
  std::optional<stream::CursorShape> CurrentCursor() override;
  std::unique_ptr<stream::Capture> OpenDisplay(const stream::CaptureOptions &options,
                                               std::function<void(stream::EncodedFrame &&)> frames,
                                               std::function<void(std::string)> stopped, std::string &error) override;
};

}  // namespace lobe::media
