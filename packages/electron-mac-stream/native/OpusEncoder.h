#pragma once

#import <AudioToolbox/AudioToolbox.h>

#include <atomic>
#include <cstdint>
#include <functional>
#include <string>
#include <vector>

namespace lobestream {

// 20 ms at 48 kHz: one Opus packet.
constexpr int kOpusFrameSamples = 960;
constexpr double kOpusSampleRate = 48000;

struct EncodedAudio {
  std::vector<uint8_t> data;  // one Opus packet (RFC 6716), as an RTP payload carries it
  double captureUs = 0;       // NowUs() clock, first sample of the packet
};

using AudioSink = std::function<void(EncodedAudio &&)>;

// Encodes interleaved stereo float PCM at 48 kHz into 20 ms Opus packets with AudioToolbox. Push()
// is called from one producer thread at a time; the sink runs on that thread.
class OpusEncoder {
 public:
  OpusEncoder(int bitrate, AudioSink sink);
  ~OpusEncoder();

  // Returns false and fills `error` when AudioToolbox cannot create the encoder.
  bool Init(std::string *error);
  void Push(const float *interleaved, size_t frames, double captureUs);

  int packets() const { return packets_.load(); }
  // RMS level of the input over about the last second, in dBFS; -inf before any input.
  double levelDb() const { return levelDb_.load(); }

 private:
  void EncodeOne(const float *frames, double captureUs);

  int bitrate_;
  AudioSink sink_;
  AudioConverterRef converter_ = nullptr;
  UInt32 maxPacketSize_ = 1500;
  std::vector<float> fifo_;  // interleaved, fewer than kOpusFrameSamples frames between pushes
  double fifoStartUs_ = 0;
  std::vector<uint8_t> output_;
  double sumSquares_ = 0;
  size_t meteredSamples_ = 0;
  std::atomic<int> packets_{0};
  std::atomic<double> levelDb_;
};

}  // namespace lobestream
