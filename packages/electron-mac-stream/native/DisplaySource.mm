#import "DisplaySource.h"

#import <CoreGraphics/CoreGraphics.h>
#import <ScreenCaptureKit/ScreenCaptureKit.h>

#import "VideoEncoder.h"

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
  if (type == SCStreamOutputTypeScreen && _source) _source->OnSample(sample);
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

DisplaySource::DisplaySource(int width, int height)
    : width_(width),
      height_(height),
      queue_(dispatch_queue_create("lobestream.display",
                                   dispatch_queue_attr_make_with_qos_class(DISPATCH_QUEUE_SERIAL,
                                                                           QOS_CLASS_USER_INTERACTIVE, 0))) {}

DisplaySource::~DisplaySource() { Stop(); }

bool DisplaySource::Start(FrameHandler onFrame, EventHandler onEvent, std::string *error) {
  onFrame_ = std::move(onFrame);
  onEvent_ = std::move(onEvent);

  __block SCShareableContent *content = nil;
  __block NSError *contentError = nil;
  dispatch_semaphore_t listed = dispatch_semaphore_create(0);
  [SCShareableContent getShareableContentExcludingDesktopWindows:NO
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
  SCDisplay *display = nil;
  CGDirectDisplayID mainId = CGMainDisplayID();
  for (SCDisplay *candidate in content.displays) {
    if (candidate.displayID == mainId) display = candidate;
  }
  if (!display) {
    *error = "The main display is not capturable";
    return false;
  }

  SCContentFilter *filter = [[SCContentFilter alloc] initWithDisplay:display excludingWindows:@[]];
  SCStreamConfiguration *config = [[SCStreamConfiguration alloc] init];
  config.width = width_;
  config.height = height_;
  config.minimumFrameInterval = CMTimeMake(1, 60);
  config.pixelFormat = kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange;
  config.colorMatrix = kCGDisplayStreamYCbCrMatrix_ITU_R_709_2;
  config.showsCursor = YES;
  // Two frames in the encoder plus the one kept for Refresh() must not starve the surface pool.
  config.queueDepth = 5;

  LobeDisplayOutput *output = [[LobeDisplayOutput alloc] initWithSource:this queue:queue_];
  SCStream *stream = [[SCStream alloc] initWithFilter:filter configuration:config delegate:output];
  NSError *addError = nil;
  if (![stream addStreamOutput:output type:SCStreamOutputTypeScreen sampleHandlerQueue:queue_ error:&addError]) {
    *error = "Adding the stream output failed: " + Describe(addError);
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
  NSNumber *displayTime = info[SCStreamFrameInfoDisplayTime];
  double captureUs = displayTime ? MachTicksToUs(displayTime.unsignedLongLongValue) : NowUs();
  if (last_) CVPixelBufferRelease(last_);
  last_ = CVPixelBufferRetain(pixelBuffer);
  if (onFrame_) onFrame_(pixelBuffer, captureUs);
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
    if (self->running_ && self->last_ && self->onFrame_) self->onFrame_(self->last_, NowUs());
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
  // Wait for a sample already running on the queue, then drop state there.
  dispatch_sync(queue_, ^{
    running_ = false;
    [output detach];
    if (last_) CVPixelBufferRelease(last_);
    last_ = nullptr;
  });
  onFrame_ = nullptr;
  onEvent_ = nullptr;
}

}  // namespace lobestream
