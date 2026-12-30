#include "media/WindowsDesktop.h"

#include <windows.h>

#include <nlohmann/json.hpp>
#include <stdexcept>

#include "Display.h"
#include "DisplayStream.h"
#include "media/WindowsAudio.h"
#include "media/WindowsClipboard.h"
#include "media/WindowsCursor.h"
#include "media/WindowsFiles.h"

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

WindowsDesktop::WindowsDesktop(stream::RdpHost *rdp) : rdp_(rdp) {}
WindowsDesktop::~WindowsDesktop() = default;

std::unique_ptr<stream::AudioCapture> WindowsDesktop::OpenAudio(stream::AudioPackets packets, std::string &error) {
  return WindowsAudio::Open(std::move(packets), error);
}

stream::Pasteboard *WindowsDesktop::Clipboard() {
  std::call_once(clipboardOnce_, [this] { clipboard_ = std::make_unique<WindowsClipboard>(); });
  return clipboard_.get();
}

stream::FileHost *WindowsDesktop::Files() {
  std::call_once(filesOnce_, [this] { files_ = std::make_unique<WindowsFiles>(); });
  return files_.get();
}

stream::DisplayInfo WindowsDesktop::MainDisplay() {
  MainDisplayInfo display = lobe::MainDisplay();
  return {display.width, display.height, display.pixelWidth, display.pixelHeight};
}

std::optional<stream::CursorShape> WindowsDesktop::CurrentCursor() { return ReadCursor(); }

namespace {

// A viewer arriving is like someone sitting down at the PC: the display wakes for capture (a
// display that is off draws nothing to duplicate).
void WakeDisplay() {
  DeclareUserActivity();
  INPUT input{};
  input.type = INPUT_MOUSE;
  input.mi.dwFlags = MOUSEEVENTF_MOVE;
  SendInput(1, &input, sizeof(input));
}

}  // namespace

std::unique_ptr<stream::Capture> WindowsDesktop::OpenDisplay(const stream::CaptureOptions &options,
                                                             std::function<void(stream::EncodedFrame &&)> frames,
                                                             std::function<void(std::string)> stopped, std::string &error) {
  DisplayStreamOptions streamOptions;
  streamOptions.width = options.width;
  streamOptions.height = options.height;
  streamOptions.frameRate = options.frameRate;
  streamOptions.bitrate = options.bitrate;
  // The viewer draws the pointer itself. Duplication: the publisher runs as SYSTEM, which cannot
  // activate Windows.Graphics.Capture (E_OUTOFMEMORY).
  streamOptions.cursor = false;
  streamOptions.duplication = true;
  auto onFrame = [frames](VideoFrameOut &&out) {
    frames(stream::EncodedFrame{std::move(out.unit), out.captureUs, out.encodedUs, out.width, out.height});
    return true;
  };
  auto onEvent = [stopped](std::string &&text) {
    auto event = nlohmann::json::parse(text, nullptr, false);
    if (event.is_object() && event.value("type", "") == "stopped") stopped(event.value("message", "Capture stopped."));
  };
  WakeDisplay();
  try {
    return std::make_unique<DisplayCapture>(std::make_unique<DisplayStream>(streamOptions, onFrame, onEvent));
  } catch (const std::exception &failure) {
    error = failure.what();
    return nullptr;
  }
}

}  // namespace lobe::media
