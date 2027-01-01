#import "VideoEncoder.h"

#import <Foundation/Foundation.h>
#include <mach/mach_time.h>

#include <cstring>

namespace lobestream {

double MachTicksToUs(uint64_t ticks) {
  static mach_timebase_info_data_t timebase = [] {
    mach_timebase_info_data_t info;
    mach_timebase_info(&info);
    return info;
  }();
  return (double)ticks * timebase.numer / timebase.denom / 1000.0;
}

double NowUs() { return MachTicksToUs(mach_absolute_time()); }

namespace {

void *PackDouble(double value) {
  void *ref;
  static_assert(sizeof(ref) == sizeof(value), "pointer must carry a double");
  std::memcpy(&ref, &value, sizeof(value));
  return ref;
}

double UnpackDouble(void *ref) {
  double value;
  std::memcpy(&value, &ref, sizeof(value));
  return value;
}

bool IsKeyframe(CMSampleBufferRef sample) {
  CFArrayRef attachments = CMSampleBufferGetSampleAttachmentsArray(sample, false);
  if (!attachments || CFArrayGetCount(attachments) == 0) return true;
  CFDictionaryRef first = (CFDictionaryRef)CFArrayGetValueAtIndex(attachments, 0);
  return !CFDictionaryContainsKey(first, kCMSampleAttachmentKey_NotSync);
}

}  // namespace

VideoEncoder::VideoEncoder(EncoderConfig config, FrameSink sink)
    : config_(config), sink_(std::move(sink)), bitrate_(config.bitrate) {}

VideoEncoder::~VideoEncoder() { Close(); }

bool VideoEncoder::EnsureSession(int width, int height) {
  if (!restartRequested_.exchange(false) && session_ && width == width_ && height == height_) return true;
  DestroySessionLocked();

  NSMutableDictionary *spec = [@{
    (id)kVTVideoEncoderSpecification_EnableHardwareAcceleratedVideoEncoder : @YES,
  } mutableCopy];
  if (config_.lowLatency) spec[(id)kVTVideoEncoderSpecification_EnableLowLatencyRateControl] = @YES;

  CMVideoCodecType codecType = config_.codec == Codec::HEVC ? kCMVideoCodecType_HEVC : kCMVideoCodecType_H264;
  VTCompressionSessionRef session = nullptr;
  OSStatus status = VTCompressionSessionCreate(kCFAllocatorDefault, width, height, codecType,
                                               (__bridge CFDictionaryRef)spec, nullptr, nullptr,
                                               &VideoEncoder::OutputCallback, this, &session);
  if (status != noErr || !session) return false;

  VTSessionSetProperty(session, kVTCompressionPropertyKey_RealTime, kCFBooleanTrue);
  VTSessionSetProperty(session, kVTCompressionPropertyKey_AllowFrameReordering, kCFBooleanFalse);
  // Says what the pictures are, so every decoder, AVFoundation's and Chromium's, shows the colours
  // the Mac shows: sRGB primaries and curve (the capture converts to sRGB), BT.709 YCbCr. Tagged
  // with BT.709's curve instead, macOS shows it at gamma 1.96 and every mid-tone comes out lighter.
  // The captured frames carry the same tags, so nothing is converted on the way in.
  VTSessionSetProperty(session, kVTCompressionPropertyKey_ColorPrimaries, kCVImageBufferColorPrimaries_ITU_R_709_2);
  VTSessionSetProperty(session, kVTCompressionPropertyKey_TransferFunction, kCVImageBufferTransferFunction_sRGB);
  VTSessionSetProperty(session, kVTCompressionPropertyKey_YCbCrMatrix, kCVImageBufferYCbCrMatrix_ITU_R_709_2);
  VTSessionSetProperty(session, kVTCompressionPropertyKey_ProfileLevel,
                       config_.codec == Codec::HEVC ? kVTProfileLevel_HEVC_Main_AutoLevel
                                                    : kVTProfileLevel_H264_High_AutoLevel);
  // Keyframes come from requests (PLI, source switch, reconnect), not from a fixed cadence.
  VTSessionSetProperty(session, kVTCompressionPropertyKey_MaxKeyFrameInterval, (__bridge CFNumberRef) @(7200));
  VTSessionSetProperty(session, kVTCompressionPropertyKey_MaxKeyFrameIntervalDuration,
                       (__bridge CFNumberRef) @(120));
  // Without low-latency rate control the encoder paces itself by this rate; twice the target keeps
  // a burst of frames from queueing (Sunshine #6249).
  VTSessionSetProperty(session, kVTCompressionPropertyKey_ExpectedFrameRate,
                       (__bridge CFNumberRef) @(config_.lowLatency ? config_.expectedFrameRate
                                                                   : config_.expectedFrameRate * 2));
  session_ = session;
  width_ = width;
  height_ = height;
  ApplyBitrateLocked(bitrate_.load());
  VTCompressionSessionPrepareToEncodeFrames(session_);
  forceKeyframe_.store(true);
  return true;
}

void VideoEncoder::ApplyBitrateLocked(int bitsPerSecond) {
  if (!session_) return;
  VTSessionSetProperty(session_, kVTCompressionPropertyKey_AverageBitRate, (__bridge CFNumberRef) @(bitsPerSecond));
  if (!config_.lowLatency) {
    // Hard cap over one second; the rtvc encoders ignore this, normal rate control needs it to
    // keep scene changes from bursting to several times the target.
    NSArray *limits = @[ @(bitsPerSecond / 8 * 3 / 2), @1 ];
    VTSessionSetProperty(session_, kVTCompressionPropertyKey_DataRateLimits, (__bridge CFArrayRef)limits);
  }
}

void VideoEncoder::SetBitrate(int bitsPerSecond) {
  bitrate_.store(bitsPerSecond);
  std::lock_guard<std::mutex> lock(mutex_);
  ApplyBitrateLocked(bitsPerSecond);
}

bool VideoEncoder::Encode(CVPixelBufferRef pixelBuffer, double captureUs) {
  std::lock_guard<std::mutex> lock(mutex_);
  if (closed_) return false;
  int width = (int)CVPixelBufferGetWidth(pixelBuffer);
  int height = (int)CVPixelBufferGetHeight(pixelBuffer);
  if (!EnsureSession(width, height)) {
    dropped_.fetch_add(1);
    return false;
  }
  if (inFlight_.load() >= kMaxInFlight) {
    dropped_.fetch_add(1);
    return false;
  }
  inFlight_.fetch_add(1);

  NSDictionary *options = nil;
  if (forceKeyframe_.exchange(false)) options = @{(id)kVTEncodeFrameOptionKey_ForceKeyFrame : @YES};
  CMTime pts = CMTimeMake((int64_t)captureUs, 1'000'000);
  OSStatus status = VTCompressionSessionEncodeFrame(session_, pixelBuffer, pts, kCMTimeInvalid,
                                                    (__bridge CFDictionaryRef)options, PackDouble(captureUs), nullptr);
  if (status != noErr) {
    lastErrorStatus_.store((int)status);
    inFlight_.fetch_sub(1);
    dropped_.fetch_add(1);
    if (options) forceKeyframe_.store(true);
    return false;
  }
  return true;
}

void VideoEncoder::OutputCallback(void *refcon, void *frameRefcon, OSStatus status, VTEncodeInfoFlags flags,
                                  CMSampleBufferRef sample) {
  static_cast<VideoEncoder *>(refcon)->HandleOutput(UnpackDouble(frameRefcon), status, flags, sample);
}

void VideoEncoder::HandleOutput(double captureUs, OSStatus status, VTEncodeInfoFlags flags, CMSampleBufferRef sample) {
  inFlight_.fetch_sub(1);
  // A rate-control skip creates no missing reference at the decoder. Forcing an IDR here
  // spends the remaining budget on large frames and can keep the encoder dropping indefinitely.
  if (status == noErr && (flags & kVTEncodeInfo_FrameDropped)) {
    dropped_.fetch_add(1);
    return;
  }
  if (status != noErr || !sample) {
    outputErrors_.fetch_add(1);
    lastErrorStatus_.store(status != noErr ? (int)status : 2);
    // A gap in the stream: the receiver can only resume from a keyframe.
    forceKeyframe_.store(true);
    return;
  }

  EncodedFrame frame;
  frame.key = IsKeyframe(sample);
  frame.captureUs = captureUs;
  frame.encodedUs = NowUs();

  CMFormatDescriptionRef format = CMSampleBufferGetFormatDescription(sample);
  CMVideoDimensions dims = CMVideoFormatDescriptionGetDimensions(format);
  frame.width = dims.width;
  frame.height = dims.height;

  if (frame.key) {
    size_t count = 0;
    bool hevc = config_.codec == Codec::HEVC;
    OSStatus psStatus =
        hevc ? CMVideoFormatDescriptionGetHEVCParameterSetAtIndex(format, 0, nullptr, nullptr, &count, nullptr)
             : CMVideoFormatDescriptionGetH264ParameterSetAtIndex(format, 0, nullptr, nullptr, &count, nullptr);
    if (psStatus == noErr) {
      for (size_t i = 0; i < count; i++) {
        const uint8_t *bytes = nullptr;
        size_t length = 0;
        if (hevc) CMVideoFormatDescriptionGetHEVCParameterSetAtIndex(format, i, &bytes, &length, nullptr, nullptr);
        else CMVideoFormatDescriptionGetH264ParameterSetAtIndex(format, i, &bytes, &length, nullptr, nullptr);
        if (bytes && length) frame.paramSets.emplace_back(bytes, bytes + length);
      }
    }
  }

  CMBlockBufferRef block = CMSampleBufferGetDataBuffer(sample);
  size_t total = CMBlockBufferGetDataLength(block);
  frame.data.resize(total);
  if (CMBlockBufferCopyDataBytes(block, 0, total, frame.data.data()) != kCMBlockBufferNoErr) {
    forceKeyframe_.store(true);
    return;
  }
  sink_(std::move(frame));
}

void VideoEncoder::DestroySessionLocked() {
  if (!session_) return;
  VTCompressionSessionCompleteFrames(session_, kCMTimeInvalid);
  VTCompressionSessionInvalidate(session_);
  CFRelease(session_);
  session_ = nullptr;
  width_ = height_ = 0;
}

void VideoEncoder::Close() {
  std::lock_guard<std::mutex> lock(mutex_);
  if (closed_) return;
  closed_ = true;
  DestroySessionLocked();
}

}  // namespace lobestream
