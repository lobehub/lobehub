#pragma once

#import <CoreMedia/CoreMedia.h>
#import <CoreVideo/CoreVideo.h>
#import <VideoToolbox/VideoToolbox.h>

#include <atomic>
#include <cstdint>
#include <functional>
#include <mutex>
#include <vector>

namespace lobestream {

enum class Codec { H264, HEVC };

struct EncoderConfig {
  Codec codec = Codec::H264;
  // kVTVideoEncoderSpecification_EnableLowLatencyRateControl (the rtvc encoders).
  bool lowLatency = true;
  int bitrate = 8'000'000;
  int expectedFrameRate = 60;
};

struct EncodedFrame {
  std::vector<uint8_t> data;  // AVCC: 4-byte big-endian length before each NAL unit
  std::vector<std::vector<uint8_t>> paramSets;  // raw NAL units, only on keyframes
  bool key = false;
  double captureUs = 0;
  double encodedUs = 0;
  int width = 0;
  int height = 0;
};

using FrameSink = std::function<void(EncodedFrame &&)>;

double NowUs();
// mach_absolute_time ticks (as ScreenCaptureKit's display time) on the NowUs() clock.
double MachTicksToUs(uint64_t ticks);

// Wraps one VTCompressionSession. Encode() is called from a single producer queue; output arrives
// on a VideoToolbox thread and is handed to the sink. At most kMaxInFlight frames are submitted at
// once; a frame offered while the encoder is full is dropped rather than queued.
class VideoEncoder {
 public:
  static constexpr int kMaxInFlight = 2;

  VideoEncoder(EncoderConfig config, FrameSink sink);
  ~VideoEncoder();

  // Returns false when the frame was dropped (encoder full or session could not be created).
  bool Encode(CVPixelBufferRef pixelBuffer, double captureUs);
  void RequestKeyframe() { forceKeyframe_.store(true); }
  // Recreate rate control on the producer queue, even if the picture size hasn't changed.
  void RequestRestart() { restartRequested_.store(true); }
  void SetBitrate(int bitsPerSecond);
  // Drains pending output and invalidates the session; no sink call happens after this returns.
  void Close();

  int droppedFrames() const { return dropped_.load(); }
  int outputErrors() const { return outputErrors_.load(); }
  int lastErrorStatus() const { return lastErrorStatus_.load(); }

 private:
  bool EnsureSession(int width, int height);
  void ApplyBitrateLocked(int bitsPerSecond);
  void DestroySessionLocked();
  static void OutputCallback(void *refcon, void *frameRefcon, OSStatus status, VTEncodeInfoFlags flags,
                             CMSampleBufferRef sample);
  void HandleOutput(double captureUs, OSStatus status, VTEncodeInfoFlags flags, CMSampleBufferRef sample);

  EncoderConfig config_;
  FrameSink sink_;
  std::mutex mutex_;  // guards session_, width_, height_, closed_
  VTCompressionSessionRef session_ = nullptr;
  int width_ = 0;
  int height_ = 0;
  bool closed_ = false;
  std::atomic<int> inFlight_{0};
  std::atomic<int> dropped_{0};
  std::atomic<int> outputErrors_{0};
  std::atomic<int> lastErrorStatus_{0};
  std::atomic<bool> forceKeyframe_{true};
  std::atomic<bool> restartRequested_{false};
  std::atomic<int> bitrate_;
};

}  // namespace lobestream
