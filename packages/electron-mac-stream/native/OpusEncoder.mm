#import "OpusEncoder.h"

#include <cmath>
#include <limits>

namespace lobestream {

namespace {

// Returned by the input callback once its frames are handed over: "no more for now", not an error.
constexpr OSStatus kNoMoreInput = 'nmi!';
constexpr int kChannels = 2;

struct PendingInput {
  const float *frames;
  bool consumed;
};

OSStatus SupplyInput(AudioConverterRef, UInt32 *ioPackets, AudioBufferList *data, AudioStreamPacketDescription **,
                     void *context) {
  auto *input = static_cast<PendingInput *>(context);
  if (input->consumed) {
    *ioPackets = 0;
    return kNoMoreInput;
  }
  data->mNumberBuffers = 1;
  data->mBuffers[0].mNumberChannels = kChannels;
  data->mBuffers[0].mData = const_cast<float *>(input->frames);
  data->mBuffers[0].mDataByteSize = kOpusFrameSamples * kChannels * sizeof(float);
  *ioPackets = kOpusFrameSamples;
  input->consumed = true;
  return noErr;
}

}  // namespace

OpusEncoder::OpusEncoder(int bitrate, AudioSink sink)
    : bitrate_(bitrate), sink_(std::move(sink)), levelDb_(-std::numeric_limits<double>::infinity()) {}

OpusEncoder::~OpusEncoder() {
  if (converter_) AudioConverterDispose(converter_);
}

bool OpusEncoder::Init(std::string *error) {
  AudioStreamBasicDescription pcm = {};
  pcm.mSampleRate = kOpusSampleRate;
  pcm.mFormatID = kAudioFormatLinearPCM;
  pcm.mFormatFlags = kAudioFormatFlagIsFloat | kAudioFormatFlagIsPacked;
  pcm.mChannelsPerFrame = kChannels;
  pcm.mBitsPerChannel = 32;
  pcm.mFramesPerPacket = 1;
  pcm.mBytesPerFrame = kChannels * sizeof(float);
  pcm.mBytesPerPacket = pcm.mBytesPerFrame;

  AudioStreamBasicDescription opus = {};
  opus.mSampleRate = kOpusSampleRate;
  opus.mFormatID = kAudioFormatOpus;
  opus.mChannelsPerFrame = kChannels;
  opus.mFramesPerPacket = kOpusFrameSamples;

  OSStatus status = AudioConverterNew(&pcm, &opus, &converter_);
  if (status != noErr) {
    *error = "Creating the Opus encoder failed (" + std::to_string((int)status) + ")";
    converter_ = nullptr;
    return false;
  }
  UInt32 bitrate = (UInt32)bitrate_;
  AudioConverterSetProperty(converter_, kAudioConverterEncodeBitRate, sizeof(bitrate), &bitrate);
  UInt32 size = sizeof(maxPacketSize_);
  if (AudioConverterGetProperty(converter_, kAudioConverterPropertyMaximumOutputPacketSize, &size, &maxPacketSize_) !=
          noErr ||
      maxPacketSize_ == 0)
    maxPacketSize_ = 1500;
  output_.resize(maxPacketSize_);
  fifo_.reserve(kOpusFrameSamples * kChannels);
  return true;
}

void OpusEncoder::Push(const float *interleaved, size_t frames, double captureUs) {
  if (!converter_) return;
  for (size_t i = 0; i < frames * kChannels; i++) sumSquares_ += (double)interleaved[i] * interleaved[i];
  meteredSamples_ += frames * kChannels;
  if (meteredSamples_ >= (size_t)kOpusSampleRate * kChannels) {
    double rms = std::sqrt(sumSquares_ / meteredSamples_);
    levelDb_.store(rms > 0 ? 20 * std::log10(rms) : -std::numeric_limits<double>::infinity());
    sumSquares_ = 0;
    meteredSamples_ = 0;
  }

  size_t offset = 0;
  // Complete a partly filled packet first.
  if (!fifo_.empty()) {
    size_t need = kOpusFrameSamples - fifo_.size() / kChannels;
    size_t take = std::min(need, frames);
    fifo_.insert(fifo_.end(), interleaved, interleaved + take * kChannels);
    offset = take;
    if (fifo_.size() / kChannels == (size_t)kOpusFrameSamples) {
      EncodeOne(fifo_.data(), fifoStartUs_);
      fifo_.clear();
    }
  }
  while (frames - offset >= (size_t)kOpusFrameSamples) {
    EncodeOne(interleaved + offset * kChannels, captureUs + offset * 1e6 / kOpusSampleRate);
    offset += kOpusFrameSamples;
  }
  if (offset < frames) {
    if (fifo_.empty()) fifoStartUs_ = captureUs + offset * 1e6 / kOpusSampleRate;
    fifo_.insert(fifo_.end(), interleaved + offset * kChannels, interleaved + frames * kChannels);
  }
}

void OpusEncoder::EncodeOne(const float *frames, double captureUs) {
  PendingInput input = {frames, false};
  AudioBufferList out = {};
  out.mNumberBuffers = 1;
  out.mBuffers[0].mNumberChannels = kChannels;
  out.mBuffers[0].mData = output_.data();
  out.mBuffers[0].mDataByteSize = (UInt32)output_.size();
  AudioStreamPacketDescription description = {};
  UInt32 packetCount = 1;
  OSStatus status =
      AudioConverterFillComplexBuffer(converter_, SupplyInput, &input, &packetCount, &out, &description);
  if ((status != noErr && status != kNoMoreInput) || packetCount == 0) return;
  UInt32 size = description.mDataByteSize ? description.mDataByteSize : out.mBuffers[0].mDataByteSize;
  EncodedAudio packet;
  packet.data.assign(output_.data() + description.mStartOffset, output_.data() + description.mStartOffset + size);
  packet.captureUs = captureUs;
  packets_.fetch_add(1);
  if (sink_) sink_(std::move(packet));
}

}  // namespace lobestream
