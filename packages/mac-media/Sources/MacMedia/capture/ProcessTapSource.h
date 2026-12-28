#pragma once

#import <CoreAudio/CoreAudio.h>
#import <Foundation/Foundation.h>

#include <functional>
#include <set>
#include <string>
#include <sys/types.h>

namespace lobestream {

// Captures the audio output of one process tree (a Simulator's launchd_sim and everything under
// it) with a Core Audio process tap (macOS 14.2+), as interleaved stereo float at 48 kHz. The tree's
// audio processes come and go (an app starts playing), so the tap is rebuilt whenever Core Audio's
// process list changes the set. The first tap asks for the "System Audio Recording Only" permission.
class ProcessTapSource {
 public:
  using PcmHandler = std::function<void(const float *interleaved, size_t frames, double captureUs)>;
  using EventHandler = std::function<void(NSDictionary *event)>;

  explicit ProcessTapSource(pid_t rootPid);
  ~ProcessTapSource();

  // Starts watching; PCM arrives on a serial queue of the source's own. Returns false and fills
  // `error` when the process list cannot be watched.
  bool Start(PcmHandler onPcm, EventHandler onEvent, std::string *error);
  // Stops capture and waits until no handler is running; safe to call twice.
  void Stop();

  // Called on queue_.
  void Refresh();
  void OnInput(const AudioBufferList *input, const AudioTimeStamp *time);

 private:
  std::set<AudioObjectID> TreeProcesses() const;
  bool BuildTap(const std::set<AudioObjectID> &processes, std::string *error);
  void TearDownTap();

  pid_t rootPid_;
  dispatch_queue_t queue_;
  PcmHandler onPcm_;
  EventHandler onEvent_;
  AudioObjectPropertyListenerBlock listener_ = nil;
  // Only touched on queue_.
  std::set<AudioObjectID> processes_;
  AudioObjectID tap_ = kAudioObjectUnknown;
  AudioObjectID aggregate_ = kAudioObjectUnknown;
  AudioDeviceIOProcID ioProc_ = nullptr;
  bool running_ = false;
};

}  // namespace lobestream
