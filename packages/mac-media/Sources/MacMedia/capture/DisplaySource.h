#pragma once

#import <CoreMedia/CoreMedia.h>

#include <atomic>
#include <memory>
#include <vector>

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
// Asks for Screen Recording: the first time it prompts, and it always lists the app under
// Privacy & Security → Screen Recording, where the user turns it on. Returns whether it is granted.
bool RequestScreenRecordingAccess();

// Captures the main display, or one window when given its id, with ScreenCaptureKit, scaled to
// width×height, at most 60 fps, with the cursor. Idle frames (nothing changed) are not delivered. Needs the Screen Recording permission,
// which also covers the system audio it captures when given an audio handler.
class DisplaySource : public FrameSource {
 public:
  // Interleaved stereo float at 48 kHz, on a queue of its own.
  using PcmHandler = std::function<void(const float *interleaved, size_t frames, double captureUs)>;

  DisplaySource(int width, int height, uint32_t windowId = 0);
  ~DisplaySource() override;

  // Set before Start(): preserve a popup's alpha until the caller can split it from its video.
  void SetWindowAlpha(bool enabled) { windowAlpha_ = enabled; }
  // Also capture what the Mac plays, except this process's own sound.
  void SetAudioHandler(PcmHandler onAudio) { onAudio_ = std::move(onAudio); }

  bool Start(FrameHandler onFrame, EventHandler onEvent, std::string *error) override;
  // Reconfigure the live window stream without stopping its video or audio.
  void ResizeWindow(int width, int height, void (^completion)(bool));
  void Refresh() override;
  void Stop() override;

  // Called on queue_ by the stream output.
  void OnSample(CMSampleBufferRef sample);
  // Called on audioQueue_ by the stream output.
  void OnAudioSample(CMSampleBufferRef sample);
  void OnStopped(NSError *error);

 private:
  int width_;
  int height_;
  uint32_t windowId_;
  bool windowAlpha_ = false;
  dispatch_queue_t queue_;
  dispatch_queue_t audioQueue_;
  id stream_ = nil;  // SCStream
  id output_ = nil;  // the SCStreamOutput / SCStreamDelegate
  FrameHandler onFrame_;
  EventHandler onEvent_;
  PcmHandler onAudio_;
  // Only touched on audioQueue_.
  std::vector<float> interleaved_;
  // Encodes the last picture again a few times once it stops changing (on queue_).
  void ScheduleSettle();
  // Only touched on queue_.
  CVPixelBufferRef last_ = nullptr;
  // Shared with the settle frames still waiting on queue_, so one that fires after Stop() does nothing.
  struct Settle {
    uint64_t generation = 0;
    bool live = true;
  };
  std::shared_ptr<Settle> settle_ = std::make_shared<Settle>();
  // Written on queue_, also read on audioQueue_.
  std::atomic<bool> running_{false};
};

}  // namespace lobestream
