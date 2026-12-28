#pragma once

#include <memory>
#include <string>
#include <vector>

#import <VideoToolbox/VideoToolbox.h>

#import "FrameSource.h"

namespace lobestream {

// Delivers a booted Simulator's main-display framebuffer straight from CoreSimDeviceIO (private
// CoreSimulator API, Xcode 27 layout): no Simulator.app window, no ScreenCaptureKit, no TCC
// permission. Frames are IOSurface-backed CVPixelBuffers (zero copy) handed to the frame handler on
// a dedicated user-interactive queue, once per rendered frame that changed pixels.
//
// A foldable has two main displays and lights one at a time. CoreSimulator does not say which, but
// the other is all black: the source delivers the lit one and reports a switch as a `panel` event.
class SimulatorSource : public FrameSource {
 public:
  // Returns nullptr and fills `error` when the device or its display cannot be found.
  static SimulatorSource *Open(const std::string &udid, const std::string &developerDir, std::string *error);
  ~SimulatorSource() override;

  // Registers the CoreSimulator callbacks. Returns false and fills `error` when registration raises.
  bool Start(FrameHandler onFrame, EventHandler onEvent, std::string *error) override;
  void Refresh() override;
  // Unregisters callbacks and waits until no handler is running; safe to call twice.
  void Stop() override;

  id device() const { return device_; }

 private:
  struct Panel {
    id screen;
    uint32_t screenId = 0;
    // A foldable's inner display is held upright in memory but shown on its side.
    bool sideways = false;
    NSUUID *token = nil;
    // Only touched on queue_.
    IOSurfaceRef surface = nullptr;
    CVPixelBufferRef pixelBuffer = nullptr;
    uint32_t lastSeed = 0;
    bool hasSeed = false;
  };

  SimulatorSource(id device, std::vector<Panel> panels);
  void OnSurface(Panel &panel, id surface);
  void OnFrame(Panel &panel);
  void Deliver(Panel &panel);
  void ReportSurface(const Panel &panel);
  void ReportPanel();
  void ScheduleLitCheck();
  void FollowLitPanel();
  CVPixelBufferRef Upright(CVPixelBufferRef sideways);
  void ReleaseRotation();

  id device_;
  dispatch_queue_t queue_;
  FrameHandler onFrame_;
  EventHandler onEvent_;
  // Fixed once constructed: the callbacks hold references into it.
  std::vector<Panel> panels_;
  size_t active_ = 0;
  bool litCheckPending_ = false;
  // Outlived by delayed checks still in the queue.
  std::shared_ptr<bool> alive_ = std::make_shared<bool>(true);
  VTPixelRotationSessionRef rotation_ = nullptr;
  CVPixelBufferPoolRef rotatedPool_ = nullptr;
  bool running_ = false;
};

}  // namespace lobestream
