#pragma once

#import <CoreVideo/CoreVideo.h>
#import <Foundation/Foundation.h>

#include <functional>
#include <string>

namespace lobestream {

// Something that produces pixel buffers to encode: a Simulator's framebuffer or the main display.
class FrameSource {
 public:
  using FrameHandler = std::function<void(CVPixelBufferRef pixelBuffer, double captureUs)>;
  using EventHandler = std::function<void(NSDictionary *event)>;

  virtual ~FrameSource() = default;

  // Starts delivering frames, each one that changed pixels, on a queue of the source's own. Returns
  // false and fills `error` when capture cannot start.
  virtual bool Start(FrameHandler onFrame, EventHandler onEvent, std::string *error) = 0;
  // Hands the last frame to the frame handler again although nothing changed: a keyframe request on
  // a still screen has no other frame to become the keyframe.
  virtual void Refresh() = 0;
  // Stops capture and waits until no handler is running; safe to call twice.
  virtual void Stop() = 0;
};

}  // namespace lobestream
