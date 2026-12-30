#import "ProcessTapSource.h"

#import <CoreAudio/AudioHardwareTapping.h>
#import <CoreAudio/CATapDescription.h>
#include <libproc.h>
#include <sys/proc_info.h>

#import "OpusEncoder.h"
#import "VideoEncoder.h"

namespace lobestream {

namespace {

constexpr AudioObjectPropertyAddress kProcessListAddress = {
    kAudioHardwarePropertyProcessObjectList, kAudioObjectPropertyScopeGlobal, kAudioObjectPropertyElementMain};

pid_t ParentOf(pid_t pid) {
  proc_bsdinfo info = {};
  if (proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, sizeof(info)) != sizeof(info)) return 0;
  return (pid_t)info.pbi_ppid;
}

bool DescendsFrom(pid_t pid, pid_t root) {
  for (int depth = 0; depth < 16 && pid > 1; depth++) {
    if (pid == root) return true;
    pid = ParentOf(pid);
  }
  return false;
}

std::string StatusText(const char *what, OSStatus status) {
  return std::string(what) + " failed (" + std::to_string((int)status) + ")";
}

OSStatus IOProc(AudioObjectID, const AudioTimeStamp *, const AudioBufferList *input, const AudioTimeStamp *inputTime,
                AudioBufferList *, const AudioTimeStamp *, void *context) {
  static_cast<ProcessTapSource *>(context)->OnInput(input, inputTime);
  return noErr;
}

}  // namespace

ProcessTapSource::ProcessTapSource(pid_t rootPid)
    : rootPid_(rootPid),
      queue_(dispatch_queue_create("lobestream.processtap",
                                   dispatch_queue_attr_make_with_qos_class(DISPATCH_QUEUE_SERIAL,
                                                                           QOS_CLASS_USER_INTERACTIVE, 0))) {}

ProcessTapSource::~ProcessTapSource() { Stop(); }

bool ProcessTapSource::Start(PcmHandler onPcm, EventHandler onEvent, std::string *error) {
  onPcm_ = std::move(onPcm);
  onEvent_ = std::move(onEvent);
  ProcessTapSource *self = this;
  listener_ = ^(UInt32, const AudioObjectPropertyAddress *) {
    self->Refresh();
  };
  OSStatus status = AudioObjectAddPropertyListenerBlock(kAudioObjectSystemObject, &kProcessListAddress, queue_, listener_);
  if (status != noErr) {
    listener_ = nil;
    *error = StatusText("Watching Core Audio processes", status);
    return false;
  }
  dispatch_sync(queue_, ^{
    running_ = true;
    Refresh();
  });
  return true;
}

std::set<AudioObjectID> ProcessTapSource::TreeProcesses() const {
  std::set<AudioObjectID> result;
  UInt32 size = 0;
  if (AudioObjectGetPropertyDataSize(kAudioObjectSystemObject, &kProcessListAddress, 0, nullptr, &size) != noErr)
    return result;
  std::vector<AudioObjectID> objects(size / sizeof(AudioObjectID));
  if (AudioObjectGetPropertyData(kAudioObjectSystemObject, &kProcessListAddress, 0, nullptr, &size, objects.data()) !=
      noErr)
    return result;
  AudioObjectPropertyAddress pidAddress = {kAudioProcessPropertyPID, kAudioObjectPropertyScopeGlobal,
                                           kAudioObjectPropertyElementMain};
  for (AudioObjectID object : objects) {
    pid_t pid = 0;
    UInt32 pidSize = sizeof(pid);
    if (AudioObjectGetPropertyData(object, &pidAddress, 0, nullptr, &pidSize, &pid) != noErr) continue;
    if (DescendsFrom(pid, rootPid_)) result.insert(object);
  }
  return result;
}

void ProcessTapSource::Refresh() {
  if (!running_) return;
  std::set<AudioObjectID> processes = TreeProcesses();
  if (processes == processes_) return;
  processes_ = processes;
  TearDownTap();
  // Nothing in the tree has opened audio yet; the next change to the list brings it.
  if (processes.empty()) return;
  std::string error;
  if (!BuildTap(processes, &error)) {
    TearDownTap();
    if (onEvent_) onEvent_(@{@"type" : @"audio-error", @"message" : @(error.c_str())});
    return;
  }
  if (onEvent_) onEvent_(@{@"type" : @"tap", @"processes" : @(processes.size())});
}

bool ProcessTapSource::BuildTap(const std::set<AudioObjectID> &processes, std::string *error) {
  NSMutableArray<NSNumber *> *list = [NSMutableArray array];
  for (AudioObjectID object : processes) [list addObject:@(object)];
  CATapDescription *description = [[CATapDescription alloc] initStereoMixdownOfProcesses:list];
  description.privateTap = YES;
  // The Mac keeps playing the Simulator's sound; the viewer gets a copy.
  description.muteBehavior = CATapUnmuted;
  OSStatus status = AudioHardwareCreateProcessTap(description, &tap_);
  if (status != noErr) {
    tap_ = kAudioObjectUnknown;
    *error = StatusText("Creating the audio tap", status);
    return false;
  }

  AudioStreamBasicDescription format = {};
  UInt32 size = sizeof(format);
  AudioObjectPropertyAddress formatAddress = {kAudioTapPropertyFormat, kAudioObjectPropertyScopeGlobal,
                                              kAudioObjectPropertyElementMain};
  if (AudioObjectGetPropertyData(tap_, &formatAddress, 0, nullptr, &size, &format) == noErr &&
      format.mSampleRate != kOpusSampleRate) {
    *error = "The Mac's audio output runs at " + std::to_string((int)format.mSampleRate) +
             " Hz; streaming Simulator sound needs 48000 Hz";
    return false;
  }

  NSDictionary *aggregate = @{
    @kAudioAggregateDeviceNameKey : @"LobeHub Stream Audio",
    @kAudioAggregateDeviceUIDKey : [NSUUID UUID].UUIDString,
    @kAudioAggregateDeviceIsPrivateKey : @YES,
    @kAudioAggregateDeviceTapAutoStartKey : @YES,
    @kAudioAggregateDeviceTapListKey : @[ @{@kAudioSubTapUIDKey : description.UUID.UUIDString} ],
  };
  status = AudioHardwareCreateAggregateDevice((__bridge CFDictionaryRef)aggregate, &aggregate_);
  if (status != noErr) {
    aggregate_ = kAudioObjectUnknown;
    *error = StatusText("Creating the audio capture device", status);
    return false;
  }
  status = AudioDeviceCreateIOProcID(aggregate_, IOProc, this, &ioProc_);
  if (status == noErr) status = AudioDeviceStart(aggregate_, ioProc_);
  if (status != noErr) {
    *error = StatusText("Starting audio capture", status);
    return false;
  }
  return true;
}

void ProcessTapSource::TearDownTap() {
  if (aggregate_ != kAudioObjectUnknown) {
    if (ioProc_) {
      // Returns once the IOProc is no longer running.
      AudioDeviceStop(aggregate_, ioProc_);
      AudioDeviceDestroyIOProcID(aggregate_, ioProc_);
    }
    AudioHardwareDestroyAggregateDevice(aggregate_);
  }
  if (tap_ != kAudioObjectUnknown) AudioHardwareDestroyProcessTap(tap_);
  ioProc_ = nullptr;
  aggregate_ = kAudioObjectUnknown;
  tap_ = kAudioObjectUnknown;
}

void ProcessTapSource::OnInput(const AudioBufferList *input, const AudioTimeStamp *time) {
  if (!input || input->mNumberBuffers == 0) return;
  double captureUs = time && (time->mFlags & kAudioTimeStampHostTimeValid) ? MachTicksToUs(time->mHostTime) : NowUs();
  // A stereo mixdown arrives interleaved in one buffer, or as one buffer per channel.
  const AudioBuffer &first = input->mBuffers[0];
  size_t frames;
  std::vector<float> interleaved;
  if (input->mNumberBuffers == 1 && first.mNumberChannels == 2) {
    frames = first.mDataByteSize / (2 * sizeof(float));
    interleaved.assign((const float *)first.mData, (const float *)first.mData + frames * 2);
  } else {
    frames = first.mDataByteSize / sizeof(float);
    interleaved.resize(frames * 2);
    const float *left = (const float *)first.mData;
    const float *right = input->mNumberBuffers > 1 ? (const float *)input->mBuffers[1].mData : left;
    for (size_t i = 0; i < frames; i++) {
      interleaved[i * 2] = left[i];
      interleaved[i * 2 + 1] = right[i];
    }
  }
  // Encoding happens off Core Audio's real-time thread.
  ProcessTapSource *self = this;
  dispatch_async(queue_, ^{
    if (self->running_ && self->onPcm_) self->onPcm_(interleaved.data(), frames, captureUs);
  });
}

void ProcessTapSource::Stop() {
  if (!listener_) return;
  AudioObjectRemovePropertyListenerBlock(kAudioObjectSystemObject, &kProcessListAddress, queue_, listener_);
  listener_ = nil;
  dispatch_sync(queue_, ^{
    running_ = false;
    TearDownTap();
  });
  // Drain PCM blocks queued before the tap stopped; they see running_ false and do nothing.
  dispatch_sync(queue_, ^{
                });
  onPcm_ = nullptr;
  onEvent_ = nullptr;
}

}  // namespace lobestream
