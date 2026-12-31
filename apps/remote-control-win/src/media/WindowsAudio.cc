#include "media/WindowsAudio.h"

#include <windows.h>
#include <audioclient.h>
#include <mmdeviceapi.h>
#include <mmreg.h>
#include <ks.h>
#include <ksmedia.h>
#include <wrl/client.h>
#include <opus/opus.h>

#include <chrono>
#include <deque>
#include <string>
#include <vector>

#include "Clock.h"
#include "Trace.h"

namespace lobe::media {

using Microsoft::WRL::ComPtr;

namespace {

constexpr int kRate = 48000;
constexpr int kChannels = 2;
constexpr int kFrameSamples = kRate / 50;  // 20 ms
constexpr int kBitrate = 64000;
// More waiting than this and the oldest is dropped: the sound stays within 100 ms of the picture.
constexpr size_t kMaxBuffered = kFrameSamples * 5 * kChannels;

// One open loopback of the default output, its samples turned into 48 kHz stereo float.
class Loopback {
 public:
  bool Open() {
    ComPtr<IMMDeviceEnumerator> devices;
    if (FAILED(CoCreateInstance(__uuidof(MMDeviceEnumerator), nullptr, CLSCTX_ALL, IID_PPV_ARGS(&devices))) ||
        FAILED(devices->GetDefaultAudioEndpoint(eRender, eConsole, &device_)))
      return false;
    LPWSTR id = nullptr;
    if (SUCCEEDED(device_->GetId(&id))) {
      id_ = id;
      CoTaskMemFree(id);
    }
    if (FAILED(device_->Activate(__uuidof(IAudioClient), CLSCTX_ALL, nullptr, &client_))) return false;
    // 48 kHz stereo float, Windows converting what the output runs at; its own format otherwise.
    WAVEFORMATEXTENSIBLE wanted{};
    wanted.Format.wFormatTag = WAVE_FORMAT_EXTENSIBLE;
    wanted.Format.nChannels = kChannels;
    wanted.Format.nSamplesPerSec = kRate;
    wanted.Format.wBitsPerSample = 32;
    wanted.Format.nBlockAlign = kChannels * 4;
    wanted.Format.nAvgBytesPerSec = kRate * wanted.Format.nBlockAlign;
    wanted.Format.cbSize = sizeof(WAVEFORMATEXTENSIBLE) - sizeof(WAVEFORMATEX);
    wanted.Samples.wValidBitsPerSample = 32;
    wanted.dwChannelMask = SPEAKER_FRONT_LEFT | SPEAKER_FRONT_RIGHT;
    wanted.SubFormat = KSDATAFORMAT_SUBTYPE_IEEE_FLOAT;
    const REFERENCE_TIME buffer = 2000000;  // 200 ms
    HRESULT hr = client_->Initialize(AUDCLNT_SHAREMODE_SHARED,
                                     AUDCLNT_STREAMFLAGS_LOOPBACK | AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM |
                                         AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY,
                                     buffer, 0, &wanted.Format, nullptr);
    if (SUCCEEDED(hr)) {
      SetFormat(&wanted.Format);
    } else {
      client_.Reset();
      WAVEFORMATEX *mix = nullptr;
      if (FAILED(device_->Activate(__uuidof(IAudioClient), CLSCTX_ALL, nullptr, &client_)) || FAILED(client_->GetMixFormat(&mix)))
        return false;
      hr = client_->Initialize(AUDCLNT_SHAREMODE_SHARED, AUDCLNT_STREAMFLAGS_LOOPBACK, buffer, 0, mix, nullptr);
      if (SUCCEEDED(hr)) SetFormat(mix);
      CoTaskMemFree(mix);
      if (FAILED(hr)) {
        Trace("audio: loopback failed (0x%08lx)", static_cast<unsigned long>(hr));
        return false;
      }
    }
    if (!readable_ || FAILED(client_->GetService(IID_PPV_ARGS(&capture_))) || FAILED(client_->Start())) return false;
    Trace("audio: loopback at %u Hz, %u channels, %u bits%s", rate_, channels_, bits_, isFloat_ ? " float" : "");
    return true;
  }

  ~Loopback() {
    if (client_) client_->Stop();
  }

  // The default output is another device now.
  bool Moved() {
    ComPtr<IMMDeviceEnumerator> devices;
    ComPtr<IMMDevice> current;
    LPWSTR id = nullptr;
    if (FAILED(CoCreateInstance(__uuidof(MMDeviceEnumerator), nullptr, CLSCTX_ALL, IID_PPV_ARGS(&devices))) ||
        FAILED(devices->GetDefaultAudioEndpoint(eRender, eConsole, &current)) || FAILED(current->GetId(&id)))
      return false;
    bool moved = id_ != id;
    CoTaskMemFree(id);
    return moved;
  }

  // Appends what arrived since the last call; false when the device went away.
  bool Drain(std::deque<float> &out) {
    while (true) {
      UINT32 next = 0;
      HRESULT hr = capture_->GetNextPacketSize(&next);
      if (FAILED(hr)) return false;
      if (next == 0) return true;
      BYTE *data = nullptr;
      UINT32 frames = 0;
      DWORD flags = 0;
      hr = capture_->GetBuffer(&data, &frames, &flags, nullptr, nullptr);
      if (FAILED(hr)) return false;
      for (UINT32 i = 0; i < frames; i++) {
        float left = 0, right = 0;
        if (!(flags & AUDCLNT_BUFFERFLAGS_SILENT)) {
          const BYTE *frame = data + static_cast<size_t>(i) * blockAlign_;
          left = Sample(frame, 0);
          right = channels_ > 1 ? Sample(frame, 1) : left;
        }
        Resampled(left, right, out);
      }
      capture_->ReleaseBuffer(frames);
    }
  }

 private:
  void SetFormat(const WAVEFORMATEX *format) {
    rate_ = format->nSamplesPerSec;
    channels_ = format->nChannels;
    bits_ = format->wBitsPerSample;
    blockAlign_ = format->nBlockAlign;
    isFloat_ = format->wFormatTag == WAVE_FORMAT_IEEE_FLOAT;
    bool pcm = format->wFormatTag == WAVE_FORMAT_PCM;
    if (format->wFormatTag == WAVE_FORMAT_EXTENSIBLE) {
      auto *extensible = reinterpret_cast<const WAVEFORMATEXTENSIBLE *>(format);
      isFloat_ = extensible->SubFormat == KSDATAFORMAT_SUBTYPE_IEEE_FLOAT;
      pcm = extensible->SubFormat == KSDATAFORMAT_SUBTYPE_PCM;
    }
    readable_ = channels_ > 0 && rate_ > 0 && ((isFloat_ && bits_ == 32) || (pcm && (bits_ == 16 || bits_ == 24 || bits_ == 32)));
  }

  float Sample(const BYTE *frame, unsigned channel) const {
    const BYTE *at = frame + channel * (bits_ / 8);
    if (isFloat_) {
      float value;
      memcpy(&value, at, 4);
      return value;
    }
    if (bits_ == 16) {
      int16_t value;
      memcpy(&value, at, 2);
      return value / 32768.0f;
    }
    if (bits_ == 24) {
      int32_t value = (at[0] << 8) | (at[1] << 16) | (at[2] << 24);
      return static_cast<float>(value / 2147483648.0);
    }
    int32_t value;
    memcpy(&value, at, 4);
    return static_cast<float>(value / 2147483648.0);
  }

  // Linear resampling to 48 kHz, for an output Windows would not convert.
  void Resampled(float left, float right, std::deque<float> &out) {
    if (rate_ == kRate) {
      out.push_back(left);
      out.push_back(right);
      return;
    }
    double step = static_cast<double>(rate_) / kRate;
    while (position_ <= 1.0) {
      out.push_back(static_cast<float>(lastLeft_ + (left - lastLeft_) * position_));
      out.push_back(static_cast<float>(lastRight_ + (right - lastRight_) * position_));
      position_ += step;
    }
    position_ -= 1.0;
    lastLeft_ = left;
    lastRight_ = right;
  }

  ComPtr<IMMDevice> device_;
  ComPtr<IAudioClient> client_;
  ComPtr<IAudioCaptureClient> capture_;
  std::wstring id_;
  unsigned rate_ = 0, channels_ = 0, bits_ = 0, blockAlign_ = 0;
  bool isFloat_ = false;
  bool readable_ = false;
  double position_ = 0;
  float lastLeft_ = 0, lastRight_ = 0;
};

}  // namespace

WindowsAudio::WindowsAudio(stream::AudioPackets packets) : packets_(std::move(packets)) {}

std::unique_ptr<WindowsAudio> WindowsAudio::Open(stream::AudioPackets packets, std::string &error) {
  int status = OPUS_OK;
  OpusEncoder *encoder = opus_encoder_create(kRate, kChannels, OPUS_APPLICATION_RESTRICTED_LOWDELAY, &status);
  if (!encoder || status != OPUS_OK) {
    error = "The sound encoder could not start.";
    return nullptr;
  }
  opus_encoder_ctl(encoder, OPUS_SET_BITRATE(kBitrate));
  std::unique_ptr<WindowsAudio> audio(new WindowsAudio(std::move(packets)));
  audio->encoder_ = encoder;
  audio->thread_ = std::thread([raw = audio.get()] { raw->Run(); });
  return audio;
}

WindowsAudio::~WindowsAudio() {
  Close();
  if (encoder_) opus_encoder_destroy(static_cast<OpusEncoder *>(encoder_));
}

void WindowsAudio::Close() {
  stop_ = true;
  if (thread_.joinable()) thread_.join();
}

void WindowsAudio::Run() {
  CoInitializeEx(nullptr, COINIT_MULTITHREADED);
  auto *encoder = static_cast<OpusEncoder *>(encoder_);
  std::unique_ptr<Loopback> loopback;
  std::deque<float> buffered;
  std::vector<float> pcm(kFrameSamples * kChannels);
  std::vector<uint8_t> packet(1500);
  auto tick = std::chrono::steady_clock::now();
  auto nextOpen = tick;
  auto nextMoveCheck = tick + std::chrono::seconds(1);
  while (!stop_) {
    tick += std::chrono::milliseconds(20);
    std::this_thread::sleep_until(tick);
    auto now = std::chrono::steady_clock::now();
    // Far behind (the PC was asleep): start the rhythm again from now.
    if (now - tick > std::chrono::milliseconds(200)) tick = now;

    if (!loopback && now >= nextOpen) {
      loopback = std::make_unique<Loopback>();
      if (!loopback->Open()) {
        loopback.reset();
        nextOpen = now + std::chrono::seconds(2);
      }
    }
    if (loopback && now >= nextMoveCheck) {
      nextMoveCheck = now + std::chrono::seconds(1);
      if (loopback->Moved()) {
        Trace("audio: the default output changed");
        loopback.reset();
        buffered.clear();
        nextOpen = now;
        continue;
      }
    }
    if (loopback && !loopback->Drain(buffered)) {
      Trace("audio: the output went away");
      loopback.reset();
      nextOpen = now + std::chrono::milliseconds(500);
    }
    while (buffered.size() > kMaxBuffered) buffered.pop_front();

    // One packet a tick: what arrived, topped up with silence.
    size_t take = std::min(buffered.size(), pcm.size());
    std::copy(buffered.begin(), buffered.begin() + static_cast<ptrdiff_t>(take), pcm.begin());
    std::fill(pcm.begin() + static_cast<ptrdiff_t>(take), pcm.end(), 0.0f);
    buffered.erase(buffered.begin(), buffered.begin() + static_cast<ptrdiff_t>(take));
    int size = opus_encode_float(encoder, pcm.data(), kFrameSamples, packet.data(), static_cast<opus_int32>(packet.size()));
    if (size <= 0) continue;
    double latencyUs = 20000.0 + static_cast<double>(buffered.size() / kChannels) * 1e6 / kRate;
    packets_(std::vector<uint8_t>(packet.begin(), packet.begin() + size), NowUs() - latencyUs);
  }
  loopback.reset();
  CoUninitialize();
}

}  // namespace lobe::media
