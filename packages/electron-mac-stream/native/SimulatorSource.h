#pragma once

#import <CoreVideo/CoreVideo.h>
#import <Foundation/Foundation.h>

#include <functional>
#include <string>

namespace lobestream {

// Delivers a booted Simulator's main-display framebuffer straight from CoreSimDeviceIO (private
// CoreSimulator API, Xcode 27 layout): no Simulator.app window, no ScreenCaptureKit, no TCC
// permission. Frames are IOSurface-backed CVPixelBuffers (zero copy) handed to the frame handler on
// a dedicated user-interactive queue, once per rendered frame that changed pixels.
class SimulatorSource {
 public:
  using FrameHandler = std::function<void(CVPixelBufferRef pixelBuffer, double captureUs)>;
  using EventHandler = std::function<void(NSDictionary *event)>;

  // Returns nullptr and fills `error` when the device or its display cannot be found.
  static SimulatorSource *Open(const std::string &udid, const std::string &developerDir, std::string *error);
  ~SimulatorSource();

  // Registers the CoreSimulator callbacks. Returns false and fills `error` when registration raises.
  bool Start(FrameHandler onFrame, EventHandler onEvent, std::string *error);
  // Hands the current framebuffer to the frame handler again even though no new frame was rendered:
  // a keyframe request on a still screen has no other frame to become the keyframe.
  void Refresh();
  // Unregisters callbacks and waits until no handler is running; safe to call twice.
  void Stop();

  id device() const { return device_; }

 private:
  SimulatorSource(id device, id screen);
  void OnSurface(id surface);
  void OnFrame();

  id device_;
  id screen_;
  NSUUID *token_ = nil;
  dispatch_queue_t queue_;
  FrameHandler onFrame_;
  EventHandler onEvent_;
  // Only touched on queue_.
  IOSurfaceRef surface_ = nullptr;
  CVPixelBufferRef pixelBuffer_ = nullptr;
  uint32_t lastSeed_ = 0;
  bool hasSeed_ = false;
  bool running_ = false;
};

}  // namespace lobestream
