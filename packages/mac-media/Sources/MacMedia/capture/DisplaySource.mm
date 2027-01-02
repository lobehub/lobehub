#import "DisplaySource.h"

#import <CoreGraphics/CoreGraphics.h>
#import <ScreenCaptureKit/ScreenCaptureKit.h>

#import "VideoEncoder.h"

#include <cstring>

// Receives ScreenCaptureKit samples on the source's queue and hands them on until detached.
@interface LobeDisplayOutput : NSObject <SCStreamOutput, SCStreamDelegate>
- (instancetype)initWithSource:(lobestream::DisplaySource *)source queue:(dispatch_queue_t)queue;
// Called on the source's queue; no sample or stop reaches the source after this.
- (void)detach;
@end

@implementation LobeDisplayOutput {
  lobestream::DisplaySource *_source;
  dispatch_queue_t _queue;
}

- (instancetype)initWithSource:(lobestream::DisplaySource *)source queue:(dispatch_queue_t)queue {
  if ((self = [super init])) {
    _source = source;
    _queue = queue;
  }
  return self;
}

- (void)detach {
  _source = nullptr;
}

- (void)stream:(SCStream *)stream didOutputSampleBuffer:(CMSampleBufferRef)sample ofType:(SCStreamOutputType)type {
  if (!_source) return;
  if (type == SCStreamOutputTypeScreen) _source->OnSample(sample);
  else if (type == SCStreamOutputTypeAudio) _source->OnAudioSample(sample);
}

- (void)stream:(SCStream *)stream didStopWithError:(NSError *)error {
  dispatch_async(_queue, ^{
    if (self->_source) self->_source->OnStopped(error);
  });
}

@end

namespace lobestream {

namespace {

constexpr int64_t kStartTimeoutNs = 5 * NSEC_PER_SEC;
constexpr int64_t kStopTimeoutNs = 2 * NSEC_PER_SEC;

std::string Describe(NSError *error) {
  return error ? std::string(error.localizedDescription.UTF8String) : std::string("unknown error");
}

}  // namespace

DisplayInfo MainDisplayInfo() {
  CGDirectDisplayID display = CGMainDisplayID();
  CGRect bounds = CGDisplayBounds(display);
  DisplayInfo info;
  info.x = bounds.origin.x;
  info.y = bounds.origin.y;
  info.width = bounds.size.width;
  info.height = bounds.size.height;
  CGDisplayModeRef mode = CGDisplayCopyDisplayMode(display);
  if (mode) {
    info.pixelWidth = (int)CGDisplayModeGetPixelWidth(mode);
    info.pixelHeight = (int)CGDisplayModeGetPixelHeight(mode);
    CGDisplayModeRelease(mode);
  }
  return info;
}

bool HasScreenRecordingAccess() { return CGPreflightScreenCaptureAccess(); }

bool RequestScreenRecordingAccess() { return CGRequestScreenCaptureAccess(); }

DisplaySource::DisplaySource(int width, int height, uint32_t windowId)
    : width_(width),
      height_(height),
      windowId_(windowId),
      queue_(dispatch_queue_create("lobestream.display",
                                   dispatch_queue_attr_make_with_qos_class(DISPATCH_QUEUE_SERIAL,
                                                                           QOS_CLASS_USER_INTERACTIVE, 0))),
      audioQueue_(dispatch_queue_create("lobestream.display-audio",
                                        dispatch_queue_attr_make_with_qos_class(DISPATCH_QUEUE_SERIAL,
                                                                                QOS_CLASS_USER_INTERACTIVE, 0))) {}

DisplaySource::~DisplaySource() { Stop(); }

static SCStreamConfiguration *Configuration(int width, int height, bool audio, bool alpha) {
  SCStreamConfiguration *config = [[SCStreamConfiguration alloc] init];
  config.width = width;
  config.height = height;
  config.minimumFrameInterval = CMTimeMake(1, 60);
  if (alpha) {
    config.pixelFormat = kCVPixelFormatType_32BGRA;
    config.backgroundColor = CGColorGetConstantColor(kCGColorClear);
    if (@available(macOS 14.0, *)) {
      config.shouldBeOpaque = NO;
      config.ignoreShadowsSingleWindow = YES;
    }
  } else {
    config.pixelFormat = kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange;
    config.colorMatrix = kCGDisplayStreamYCbCrMatrix_ITU_R_709_2;
  }
  // In sRGB, which the stream says it is (BT.709): left in the display's own space (Display P3 on a
  // MacBook), its colours would be shown as sRGB and come out washed out on the viewer.
  config.colorSpaceName = kCGColorSpaceSRGB;
  // The viewer's own pointer already sits where the remote one is, without the round trip; a
  // captured cursor would draw a second, lagging one beside it.
  config.showsCursor = NO;
  // Two frames in the encoder plus the one kept for Refresh() must not starve the surface pool.
  config.queueDepth = 5;
  if (audio) {
    config.capturesAudio = YES;
    // The stream host's own sound (none today) never echoes back to the viewer.
    config.excludesCurrentProcessAudio = YES;
    config.sampleRate = 48000;
    config.channelCount = 2;
  }

  return config;
}

void DisplaySource::ResizeWindow(int width, int height, void (^completion)(bool)) {
  SCStream *stream = stream_;
  if (!stream || !windowId_ || width < 2 || height < 2) {
    completion(false);
    return;
  }
  // The completion can outlive this source. VideoEncoder picks up the new buffer
  // dimensions and starts the new format with a keyframe on the same serial queue.
  SCStreamConfiguration *config = Configuration(width, height, !!onAudio_, windowAlpha_);
  // Fusion input uses the whole picture even when the window changes shape again.
  config.scalesToFit = YES;
  if (@available(macOS 14.0, *)) config.preservesAspectRatio = NO;
  [stream updateConfiguration:config
            completionHandler:^(NSError *error) {
              completion(error == nil);
            }];
}

bool DisplaySource::Start(FrameHandler onFrame, EventHandler onEvent, std::string *error) {
  onFrame_ = std::move(onFrame);
  onEvent_ = std::move(onEvent);

  __block SCShareableContent *content = nil;
  __block NSError *contentError = nil;
  dispatch_semaphore_t listed = dispatch_semaphore_create(0);
  [SCShareableContent getShareableContentExcludingDesktopWindows:windowId_ != 0
                                             onScreenWindowsOnly:YES
                                               completionHandler:^(SCShareableContent *result, NSError *failure) {
                                                 content = result;
                                                 contentError = failure;
                                                 dispatch_semaphore_signal(listed);
                                               }];
  if (dispatch_semaphore_wait(listed, dispatch_time(DISPATCH_TIME_NOW, kStartTimeoutNs)) != 0) {
    *error = "Listing displays timed out";
    return false;
  }
  if (!content) {
    *error = "Listing displays failed: " + Describe(contentError);
    return false;
  }
  SCContentFilter *filter = nil;
  if (windowId_ != 0) {
    for (SCWindow *candidate in content.windows) {
      if (candidate.windowID == windowId_) filter = [[SCContentFilter alloc] initWithDesktopIndependentWindow:candidate];
    }
    if (!filter) {
      *error = "The window is no longer on screen";
      return false;
    }
  } else {
    SCDisplay *display = nil;
    CGDirectDisplayID mainId = CGMainDisplayID();
    for (SCDisplay *candidate in content.displays) {
      if (candidate.displayID == mainId) display = candidate;
    }
    if (!display) {
      *error = "The main display is not capturable";
      return false;
    }
    filter = [[SCContentFilter alloc] initWithDisplay:display excludingWindows:@[]];
  }
  SCStreamConfiguration *config = Configuration(width_, height_, !!onAudio_, windowAlpha_);

  LobeDisplayOutput *output = [[LobeDisplayOutput alloc] initWithSource:this queue:queue_];
  SCStream *stream = [[SCStream alloc] initWithFilter:filter configuration:config delegate:output];
  NSError *addError = nil;
  if (![stream addStreamOutput:output type:SCStreamOutputTypeScreen sampleHandlerQueue:queue_ error:&addError]) {
    *error = "Adding the stream output failed: " + Describe(addError);
    return false;
  }
  if (onAudio_ &&
      ![stream addStreamOutput:output type:SCStreamOutputTypeAudio sampleHandlerQueue:audioQueue_ error:&addError]) {
    *error = "Adding the audio output failed: " + Describe(addError);
    return false;
  }
  dispatch_sync(queue_, ^{
    running_ = true;
  });

  __block NSError *startError = nil;
  dispatch_semaphore_t started = dispatch_semaphore_create(0);
  [stream startCaptureWithCompletionHandler:^(NSError *failure) {
    startError = failure;
    dispatch_semaphore_signal(started);
  }];
  bool timedOut = dispatch_semaphore_wait(started, dispatch_time(DISPATCH_TIME_NOW, kStartTimeoutNs)) != 0;
  stream_ = stream;
  output_ = output;
  if (timedOut || startError) {
    *error = timedOut ? "Starting screen capture timed out" : "Starting screen capture failed: " + Describe(startError);
    Stop();
    return false;
  }
  return true;
}

void DisplaySource::OnSample(CMSampleBufferRef sample) {
  if (!running_ || !CMSampleBufferIsValid(sample)) return;
  CFArrayRef attachments = CMSampleBufferGetSampleAttachmentsArray(sample, false);
  if (!attachments || CFArrayGetCount(attachments) == 0) return;
  NSDictionary *info = (__bridge NSDictionary *)CFArrayGetValueAtIndex(attachments, 0);
  // Idle (nothing changed), blank and suspended frames carry no new picture.
  NSNumber *status = info[SCStreamFrameInfoStatus];
  if (!status || status.integerValue != SCFrameStatusComplete) return;
  CVPixelBufferRef pixelBuffer = CMSampleBufferGetImageBuffer(sample);
  if (!pixelBuffer) return;
  // The capture converts to sRGB but labels the curve BT.709. Believed, the encoder converts it
  // again (or a decoder shows it at gamma 1.96), and every mid-tone comes out lighter and paler.
  CVBufferSetAttachment(pixelBuffer, kCVImageBufferTransferFunctionKey, kCVImageBufferTransferFunction_sRGB,
                        kCVAttachmentMode_ShouldPropagate);
  NSNumber *displayTime = info[SCStreamFrameInfoDisplayTime];
  double captureUs = displayTime ? MachTicksToUs(displayTime.unsignedLongLongValue) : NowUs();
  if (last_) CVPixelBufferRelease(last_);
  last_ = CVPixelBufferRetain(pixelBuffer);
  if (onFrame_) onFrame_(pixelBuffer, captureUs);
  ScheduleSettle();
}

// ScreenCaptureKit sends nothing while the picture stays still, so the viewer keeps whatever the
// encoder made of the last change: soft text after a burst or a keyframe. Encoding the same picture
// again once it settles spends the idle budget on sharpening it; a new change cancels them. On a 4K
// text picture at 20 Mbps these five took a keyframe from 33.6 to 41.0 dB for about 120 KB; at 10
// Mbps and below low-latency rate control drops them, as it does any frame over its budget.
static constexpr int64_t kSettleMs[] = {150, 300, 600, 1200, 2400};

void DisplaySource::ScheduleSettle() {
  std::shared_ptr<Settle> settle = settle_;
  uint64_t generation = ++settle->generation;
  DisplaySource *self = this;
  for (int64_t ms : kSettleMs) {
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, ms * NSEC_PER_MSEC), queue_, ^{
      if (!settle->live || settle->generation != generation) return;
      if (self->running_ && self->last_ && self->onFrame_) self->onFrame_(self->last_, NowUs());
    });
  }
}

void DisplaySource::OnAudioSample(CMSampleBufferRef sample) {
  if (!running_ || !onAudio_ || !CMSampleBufferIsValid(sample)) return;
  const AudioStreamBasicDescription *format =
      CMAudioFormatDescriptionGetStreamBasicDescription(CMSampleBufferGetFormatDescription(sample));
  if (!format || format->mFormatID != kAudioFormatLinearPCM || !(format->mFormatFlags & kAudioFormatFlagIsFloat) ||
      format->mSampleRate != 48000)
    return;
  size_t listSize = 0;
  CMSampleBufferGetAudioBufferListWithRetainedBlockBuffer(sample, &listSize, nullptr, 0, nullptr, nullptr, 0, nullptr);
  std::vector<uint8_t> storage(listSize);
  auto *list = reinterpret_cast<AudioBufferList *>(storage.data());
  CMBlockBufferRef block = nullptr;
  if (CMSampleBufferGetAudioBufferListWithRetainedBlockBuffer(sample, nullptr, list, listSize, nullptr, nullptr,
                                                              kCMSampleBufferFlag_AudioBufferList_Assure16ByteAlignment,
                                                              &block) != noErr)
    return;
  size_t frames = (size_t)CMSampleBufferGetNumSamples(sample);
  interleaved_.resize(frames * 2);
  bool nonInterleaved = format->mFormatFlags & kAudioFormatFlagIsNonInterleaved;
  if (nonInterleaved) {
    const float *left = (const float *)list->mBuffers[0].mData;
    const float *right = list->mNumberBuffers > 1 ? (const float *)list->mBuffers[1].mData : left;
    for (size_t i = 0; i < frames; i++) {
      interleaved_[i * 2] = left[i];
      interleaved_[i * 2 + 1] = right[i];
    }
  } else if (format->mChannelsPerFrame == 2) {
    std::memcpy(interleaved_.data(), list->mBuffers[0].mData, frames * 2 * sizeof(float));
  } else {
    const float *mono = (const float *)list->mBuffers[0].mData;
    for (size_t i = 0; i < frames; i++) interleaved_[i * 2] = interleaved_[i * 2 + 1] = mono[i * format->mChannelsPerFrame];
  }
  if (block) CFRelease(block);
  // ScreenCaptureKit stamps samples on the host clock, the same clock as NowUs().
  CMTime pts = CMSampleBufferGetPresentationTimeStamp(sample);
  double captureUs = CMTIME_IS_VALID(pts) ? CMTimeGetSeconds(pts) * 1e6 : NowUs();
  onAudio_(interleaved_.data(), frames, captureUs);
}

void DisplaySource::OnStopped(NSError *error) {
  if (!running_) return;
  running_ = false;
  // Permission revoked, display gone, or the system stopped sharing.
  if (onEvent_) onEvent_(@{@"type" : @"stopped", @"message" : @(Describe(error).c_str())});
}

void DisplaySource::Refresh() {
  DisplaySource *self = this;
  dispatch_async(queue_, ^{
    if (!self->running_ || !self->last_ || !self->onFrame_) return;
    self->onFrame_(self->last_, NowUs());
    self->ScheduleSettle();
  });
}

void DisplaySource::Stop() {
  if (!stream_) return;
  SCStream *stream = stream_;
  LobeDisplayOutput *output = output_;
  stream_ = nil;
  output_ = nil;
  dispatch_semaphore_t stopped = dispatch_semaphore_create(0);
  [stream stopCaptureWithCompletionHandler:^(NSError *) {
    dispatch_semaphore_signal(stopped);
  }];
  dispatch_semaphore_wait(stopped, dispatch_time(DISPATCH_TIME_NOW, kStopTimeoutNs));
  [stream removeStreamOutput:output type:SCStreamOutputTypeScreen error:nil];
  if (onAudio_) [stream removeStreamOutput:output type:SCStreamOutputTypeAudio error:nil];
  // Wait for an audio sample already running on its queue.
  dispatch_sync(audioQueue_, ^{
                });
  // Wait for a sample already running on the queue, then drop state there.
  dispatch_sync(queue_, ^{
    running_ = false;
    settle_->live = false;
    [output detach];
    if (last_) CVPixelBufferRelease(last_);
    last_ = nullptr;
  });
  onFrame_ = nullptr;
  onEvent_ = nullptr;
  onAudio_ = nullptr;
}

}  // namespace lobestream
