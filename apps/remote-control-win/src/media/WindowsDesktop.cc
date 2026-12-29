#include "media/WindowsDesktop.h"

#include <nlohmann/json.hpp>
#include <stdexcept>

#include "Display.h"
#include "DisplayStream.h"
#include "media/WindowsCursor.h"

namespace lobe::media {
namespace {

class DisplayCapture : public stream::Capture {
 public:
  explicit DisplayCapture(std::unique_ptr<DisplayStream> stream) : stream_(std::move(stream)) {}
  ~DisplayCapture() override { Close(); }
  void RequestKeyframe() override { stream_->RequestKeyframe(); }
  void SetBitrate(uint32_t bitrate) override { stream_->SetBitrate(bitrate); }
  void Close() override { stream_->Close(); }

 private:
  std::unique_ptr<DisplayStream> stream_;
};

}  // namespace

stream::DisplayInfo WindowsDesktop::MainDisplay() {
  MainDisplayInfo display = lobe::MainDisplay();
  return {display.width, display.height, display.pixelWidth, display.pixelHeight};
}

std::optional<stream::CursorShape> WindowsDesktop::CurrentCursor() { return ReadCursor(); }

std::unique_ptr<stream::Capture> WindowsDesktop::OpenDisplay(const stream::CaptureOptions &options,
                                                             std::function<void(stream::EncodedFrame &&)> frames,
                                                             std::function<void(std::string)> stopped, std::string &error) {
  DisplayStreamOptions streamOptions;
  streamOptions.width = options.width;
  streamOptions.height = options.height;
  streamOptions.frameRate = options.frameRate;
  streamOptions.bitrate = options.bitrate;
  // The viewer draws the pointer itself.
  streamOptions.cursor = false;
  auto onFrame = [frames](VideoFrameOut &&out) {
    frames(stream::EncodedFrame{std::move(out.unit), out.captureUs, out.encodedUs, out.width, out.height});
    return true;
  };
  auto onEvent = [stopped](std::string &&text) {
    auto event = nlohmann::json::parse(text, nullptr, false);
    if (event.is_object() && event.value("type", "") == "stopped") stopped(event.value("message", "Capture stopped."));
  };
  try {
    return std::make_unique<DisplayCapture>(std::make_unique<DisplayStream>(streamOptions, onFrame, onEvent));
  } catch (const std::exception &failure) {
    error = failure.what();
    return nullptr;
  }
}

}  // namespace lobe::media
