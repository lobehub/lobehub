#pragma once

#import <CoreMedia/CoreMedia.h>

#import "FrameSource.h"

namespace lobestream {

struct DisplayInfo {
  // Global display coordinates, in points.
  double x = 0;
  double y = 0;
  double width = 0;
  double height = 0;
  // Native pixels of the current display mode.
  int pixelWidth = 0;
  int pixelHeight = 0;
};

DisplayInfo MainDisplayInfo();
// Whether this process may capture the screen (Screen Recording). Does not prompt.
bool HasScreenRecordingAccess();

// Captures the main display with ScreenCaptureKit, scaled to width×height, at most 60 fps, with the
// cursor. Idle frames (nothing changed) are not delivered. Needs the Screen Recording permission.
class DisplaySource : public FrameSource {
 public:
  DisplaySource(int width, int height);
  ~DisplaySource() override;

  bool Start(FrameHandler onFrame, EventHandler onEvent, std::string *error) override;
  void Refresh() override;
  void Stop() override;

  // Called on queue_ by the stream output.
  void OnSample(CMSampleBufferRef sample);
  void OnStopped(NSError *error);

 private:
  int width_;
  int height_;
  dispatch_queue_t queue_;
  id stream_ = nil;  // SCStream
  id output_ = nil;  // the SCStreamOutput / SCStreamDelegate
  FrameHandler onFrame_;
  EventHandler onEvent_;
  // Only touched on queue_.
  CVPixelBufferRef last_ = nullptr;
  bool running_ = false;
};

}  // namespace lobestream
