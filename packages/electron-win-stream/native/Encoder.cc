#include "Encoder.h"

// ICodecAPI is declared with the DirectShow interfaces.
#include <strmif.h>
#include <codecapi.h>
#include <mfapi.h>
#include <mferror.h>
#include <mfidl.h>
#include <mftransform.h>

#include <atomic>
#include <condition_variable>
#include <deque>
#include <mutex>
#include <thread>
#include <utility>

#include "Clock.h"
#include "Trace.h"

using Microsoft::WRL::ComPtr;

namespace lobe {
namespace {

constexpr int64_t kHnsPerSecond = 10'000'000;

std::string Narrow(const wchar_t *text) {
  if (!text) return {};
  int size = WideCharToMultiByte(CP_UTF8, 0, text, -1, nullptr, 0, nullptr, nullptr);
  std::string out(size > 0 ? size - 1 : 0, '\0');
  if (size > 1) WideCharToMultiByte(CP_UTF8, 0, text, -1, out.data(), size, nullptr, nullptr);
  return out;
}

std::string HrText(const char *what, HRESULT hr) {
  char buffer[96];
  snprintf(buffer, sizeof(buffer), "%s failed (0x%08lx)", what, static_cast<unsigned long>(hr));
  return buffer;
}

void EnsureMediaFoundation() {
  static std::once_flag once;
  std::call_once(once, [] { MFStartup(MF_VERSION, MFSTARTUP_NOSOCKET); });
}

std::vector<ComPtr<IMFActivate>> EnumHardware() {
  EnsureMediaFoundation();
  MFT_REGISTER_TYPE_INFO input{MFMediaType_Video, MFVideoFormat_NV12};
  MFT_REGISTER_TYPE_INFO output{MFMediaType_Video, MFVideoFormat_H264};
  IMFActivate **activates = nullptr;
  UINT32 count = 0;
  std::vector<ComPtr<IMFActivate>> result;
  if (FAILED(MFTEnumEx(MFT_CATEGORY_VIDEO_ENCODER, MFT_ENUM_FLAG_HARDWARE | MFT_ENUM_FLAG_SORTANDFILTER, &input,
                       &output, &activates, &count))) {
    return result;
  }
  for (UINT32 i = 0; i < count; i++) {
    result.emplace_back(activates[i]);
    activates[i]->Release();
  }
  CoTaskMemFree(activates);
  return result;
}

std::string FriendlyName(IMFActivate *activate) {
  wchar_t *name = nullptr;
  UINT32 length = 0;
  std::string out = "H.264 encoder";
  if (SUCCEEDED(activate->GetAllocatedString(MFT_FRIENDLY_NAME_Attribute, &name, &length))) {
    out = Narrow(name);
    CoTaskMemFree(name);
  }
  return out;
}

HRESULT SetVideoTypes(IMFTransform *mft, const EncoderConfig &config) {
  ComPtr<IMFMediaType> output;
  HRESULT hr = MFCreateMediaType(&output);
  if (FAILED(hr)) return hr;
  output->SetGUID(MF_MT_MAJOR_TYPE, MFMediaType_Video);
  output->SetGUID(MF_MT_SUBTYPE, MFVideoFormat_H264);
  output->SetUINT32(MF_MT_AVG_BITRATE, config.bitrate);
  MFSetAttributeSize(output.Get(), MF_MT_FRAME_SIZE, config.width, config.height);
  MFSetAttributeRatio(output.Get(), MF_MT_FRAME_RATE, config.frameRate, 1);
  MFSetAttributeRatio(output.Get(), MF_MT_PIXEL_ASPECT_RATIO, 1, 1);
  output->SetUINT32(MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive);
  output->SetUINT32(MF_MT_MPEG2_PROFILE, eAVEncH264VProfile_High);
  // BT.709 limited range, what the D3D11 video processor writes and the viewer decodes as.
  output->SetUINT32(MF_MT_VIDEO_PRIMARIES, MFVideoPrimaries_BT709);
  output->SetUINT32(MF_MT_TRANSFER_FUNCTION, MFVideoTransFunc_709);
  output->SetUINT32(MF_MT_YUV_MATRIX, MFVideoTransferMatrix_BT709);
  output->SetUINT32(MF_MT_VIDEO_NOMINAL_RANGE, MFNominalRange_16_235);
  hr = mft->SetOutputType(0, output.Get(), 0);
  if (FAILED(hr)) return hr;

  ComPtr<IMFMediaType> input;
  hr = MFCreateMediaType(&input);
  if (FAILED(hr)) return hr;
  input->SetGUID(MF_MT_MAJOR_TYPE, MFMediaType_Video);
  input->SetGUID(MF_MT_SUBTYPE, MFVideoFormat_NV12);
  MFSetAttributeSize(input.Get(), MF_MT_FRAME_SIZE, config.width, config.height);
  MFSetAttributeRatio(input.Get(), MF_MT_FRAME_RATE, config.frameRate, 1);
  MFSetAttributeRatio(input.Get(), MF_MT_PIXEL_ASPECT_RATIO, 1, 1);
  input->SetUINT32(MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive);
  return mft->SetInputType(0, input.Get(), 0);
}

void SetCodecValue(ICodecAPI *codec, const GUID &key, UINT32 value) {
  if (!codec) return;
  VARIANT variant;
  VariantInit(&variant);
  variant.vt = VT_UI4;
  variant.ulVal = value;
  codec->SetValue(&key, &variant);
}

// Low latency, no B-frames, constant bit rate, keyframes on request rather than on a short GOP.
void ConfigureCodec(ICodecAPI *codec, const EncoderConfig &config) {
  SetCodecValue(codec, CODECAPI_AVLowLatencyMode, VARIANT_TRUE);
  // Speed over quality: a 4K frame at the default preset takes the encoder longer than a frame
  // lasts at 60 fps, and in low-latency mode it takes the next frame only once that one is out.
  SetCodecValue(codec, CODECAPI_AVEncCommonQualityVsSpeed, 0);
  SetCodecValue(codec, CODECAPI_AVEncCommonRateControlMode, eAVEncCommonRateControlMode_CBR);
  SetCodecValue(codec, CODECAPI_AVEncCommonMeanBitRate, config.bitrate);
  SetCodecValue(codec, CODECAPI_AVEncMPVDefaultBPictureCount, 0);
  SetCodecValue(codec, CODECAPI_AVEncMPVGOPSize, static_cast<UINT32>(config.frameRate) * 10);
}

// Shared by both encoders: sample timestamps, matching outputs to capture times, and output reading.
class EncoderBase : public Encoder {
 public:
  EncoderBase(std::string name, bool hardware, EncodedSink sink)
      : name_(std::move(name)), hardware_(hardware), sink_(std::move(sink)) {}

  void RequestKeyframe() override {
    std::lock_guard<std::mutex> lock(codecMutex_);
    SetCodecValue(codec_.Get(), CODECAPI_AVEncVideoForceKeyFrame, 1);
  }

  void SetBitrate(uint32_t bitrate) override {
    std::lock_guard<std::mutex> lock(codecMutex_);
    SetCodecValue(codec_.Get(), CODECAPI_AVEncCommonMeanBitRate, bitrate);
  }

  uint64_t outputs() const override { return outputs_.load(); }
  uint64_t inputs() const override { return inputs_.load(); }
  double lastOutputUs() const override { return lastOutputUs_.load(); }
  bool failed() const override { return failed_.load(); }
  const std::string &name() const override { return name_; }
  bool hardware() const override { return hardware_; }

 protected:
  int64_t NextSampleTime(double captureUs) {
    int64_t time = static_cast<int64_t>(captureUs * 10.0);
    // Strictly increasing, as encoders expect, even for a frame re-sent for a keyframe.
    if (time <= lastSampleTime_) time = lastSampleTime_ + 1;
    lastSampleTime_ = time;
    {
      std::lock_guard<std::mutex> lock(timesMutex_);
      pending_.emplace_back(time, captureUs);
      while (pending_.size() > 64) pending_.pop_front();
    }
    inputs_++;
    return time;
  }

  // Reads one output sample into the sink, or drops it (`deliver` false). Hardware MFTs give their
  // own samples; the software one writes into ours.
  HRESULT DrainOne(IMFTransform *mft, DWORD streamFlags, DWORD bufferSize, bool deliver = true) {
    MFT_OUTPUT_DATA_BUFFER output{};
    ComPtr<IMFSample> ownSample;
    if (!(streamFlags & (MFT_OUTPUT_STREAM_PROVIDES_SAMPLES | MFT_OUTPUT_STREAM_CAN_PROVIDE_SAMPLES))) {
      ComPtr<IMFMediaBuffer> buffer;
      HRESULT hr = MFCreateSample(&ownSample);
      if (SUCCEEDED(hr)) hr = MFCreateMemoryBuffer(bufferSize ? bufferSize : 4 * 1024 * 1024, &buffer);
      if (SUCCEEDED(hr)) hr = ownSample->AddBuffer(buffer.Get());
      if (FAILED(hr)) return hr;
      output.pSample = ownSample.Get();
    }
    DWORD status = 0;
    HRESULT hr = mft->ProcessOutput(0, 1, &output, &status);
    if (output.pEvents) output.pEvents->Release();
    if (FAILED(hr)) {
      if (output.pSample && !ownSample) output.pSample->Release();
      return hr;
    }
    ComPtr<IMFSample> sample;
    if (ownSample) sample = ownSample;
    else sample.Attach(output.pSample);
    if (deliver) Deliver(sample.Get());
    return S_OK;
  }

  ComPtr<ICodecAPI> codec_;
  std::mutex codecMutex_;
  std::atomic<bool> failed_{false};

 private:
  std::atomic<double> lastOutputUs_{0};
  void Deliver(IMFSample *sample) {
    ComPtr<IMFMediaBuffer> buffer;
    if (FAILED(sample->ConvertToContiguousBuffer(&buffer))) return;
    BYTE *data = nullptr;
    DWORD length = 0;
    if (FAILED(buffer->Lock(&data, nullptr, &length))) return;
    EncodedOutput out;
    out.annexB.assign(data, data + length);
    buffer->Unlock();
    UINT32 clean = 0;
    out.key = SUCCEEDED(sample->GetUINT32(MFSampleExtension_CleanPoint, &clean)) && clean;
    LONGLONG time = 0;
    sample->GetSampleTime(&time);
    out.captureUs = static_cast<double>(time) / 10.0;
    {
      std::lock_guard<std::mutex> lock(timesMutex_);
      while (!pending_.empty() && pending_.front().first < time) pending_.pop_front();
      if (!pending_.empty() && pending_.front().first == time) {
        out.captureUs = pending_.front().second;
        pending_.pop_front();
      }
    }
    out.encodedUs = NowUs();
    lastOutputUs_ = out.encodedUs;
    outputs_++;
    if (sink_) sink_(std::move(out));
  }

  std::string name_;
  bool hardware_;
  EncodedSink sink_;
  int64_t lastSampleTime_ = 0;
  std::mutex timesMutex_;
  std::deque<std::pair<int64_t, double>> pending_;
  std::atomic<uint64_t> outputs_{0};
  std::atomic<uint64_t> inputs_{0};
};

// A hardware MFT, asynchronous: it asks for input (METransformNeedInput) and announces output
// (METransformHaveOutput) as events. Every call into it is made from one thread of its own, which
// reads events without blocking; calls from several threads at once deadlocked Intel's encoder.
// A frame offered before the encoder asks for one waits in a single slot, replaced by a newer one.
class HardwareEncoder final : public EncoderBase {
 public:
  HardwareEncoder(std::string name, EncodedSink sink) : EncoderBase(std::move(name), true, std::move(sink)) {}

  // NVIDIA's MFT encodes on Media Foundation work-queue threads, and each frame it has taken calls
  // back into it from there when done, through a pointer that holds no reference. Released with a
  // frame still in flight, the MFT was freed under that callback, which then entered a freed critical
  // section (c0000005 in nvEncMFTH264x on an RTWorkQ thread when a viewer's session was replaced).
  // So the run loop drains it before it ends (Drain), and only an encoder that finished every frame
  // is shut down and released, before the device manager it encodes with.
  ~HardwareEncoder() override {
    Trace("encoder: stopping");
    {
      std::lock_guard<std::mutex> lock(slotMutex_);
      stop_ = true;
    }
    wake_.notify_all();
    const bool ran = thread_.joinable();
    if (ran) thread_.join();
    Trace("encoder: thread joined");
    if (!mft_) return;
    // Asynchronous MFTs must be shut down before they are released. One that never ran (Open failed)
    // holds no frames.
    if (!shutdown_) mft_.As(&shutdown_);
    if (shutdown_) shutdown_->Shutdown();
    if (ran && !drained_) {
      // Frames may still be in flight and call back into it: leaking it is the lesser harm.
      Trace("encoder: did not drain, left allocated rather than freed under its own callbacks");
      (void)generator_.Detach();
      (void)shutdown_.Detach();
      (void)codec_.Detach();
      (void)mft_.Detach();
      (void)manager_.Detach();
      return;
    }
    generator_.Reset();
    shutdown_.Reset();
    codec_.Reset();
    mft_.Reset();
    manager_.Reset();
  }

  bool Open(IMFActivate *activate, ID3D11Device *device, const EncoderConfig &config, std::string &error) {
    config_ = config;
    HRESULT hr = activate->ActivateObject(IID_PPV_ARGS(&mft_));
    if (FAILED(hr)) return error = HrText("ActivateObject", hr), false;
    ComPtr<IMFAttributes> attributes;
    if (SUCCEEDED(mft_->GetAttributes(&attributes))) {
      UINT32 async = 0;
      if (FAILED(attributes->GetUINT32(MF_TRANSFORM_ASYNC, &async)) || !async) {
        return error = "the hardware encoder is not asynchronous", false;
      }
      attributes->SetUINT32(MF_TRANSFORM_ASYNC_UNLOCK, TRUE);
      attributes->SetUINT32(MF_LOW_LATENCY, TRUE);
    }
    UINT token = 0;
    hr = MFCreateDXGIDeviceManager(&token, &manager_);
    if (SUCCEEDED(hr)) hr = manager_->ResetDevice(device, token);
    if (SUCCEEDED(hr)) hr = mft_->ProcessMessage(MFT_MESSAGE_SET_D3D_MANAGER, reinterpret_cast<ULONG_PTR>(manager_.Get()));
    if (FAILED(hr)) return error = HrText("SET_D3D_MANAGER", hr), false;
    mft_.As(&codec_);
    ConfigureCodec(codec_.Get(), config);
    hr = SetVideoTypes(mft_.Get(), config);
    if (FAILED(hr)) return error = HrText("SetMediaType", hr), false;
    MFT_OUTPUT_STREAM_INFO info{};
    mft_->GetOutputStreamInfo(0, &info);
    outputFlags_ = info.dwFlags;
    outputSize_ = info.cbSize;
    hr = mft_.As(&generator_);
    if (FAILED(hr)) return error = HrText("IMFMediaEventGenerator", hr), false;
    mft_.As(&shutdown_);
    mft_->ProcessMessage(MFT_MESSAGE_COMMAND_FLUSH, 0);
    mft_->ProcessMessage(MFT_MESSAGE_NOTIFY_BEGIN_STREAMING, 0);
    mft_->ProcessMessage(MFT_MESSAGE_NOTIFY_START_OF_STREAM, 0);
    thread_ = std::thread([this] { Run(); });
    return true;
  }

  bool Encode(ID3D11Texture2D *nv12, double captureUs) override {
    bool replaced;
    {
      std::lock_guard<std::mutex> lock(slotMutex_);
      if (stop_) return false;
      replaced = waiting_ != nullptr;
      waiting_ = nv12;
      waitingUs_ = captureUs;
    }
    wake_.notify_all();
    return !replaced;
  }

  void RequestKeyframe() override {
    keyframe_ = true;
    wake_.notify_all();
  }

  void SetBitrate(uint32_t bitrate) override {
    bitrate_ = bitrate;
    wake_.notify_all();
  }

 private:
  void Run() {
    Loop();
    // Every call into the MFT stays on this thread, the last ones included.
    drained_ = Drain();
    mft_->ProcessMessage(MFT_MESSAGE_NOTIFY_END_STREAMING, 0);
  }

  // Has the MFT finish the frames it holds and waits until it says so (METransformDrainComplete), so
  // none is left to call back into it once it is released. Their output is dropped: the encoder is
  // going away. False when it does not finish in time.
  bool Drain() {
    mft_->ProcessMessage(MFT_MESSAGE_NOTIFY_END_OF_STREAM, 0);
    HRESULT hr = mft_->ProcessMessage(MFT_MESSAGE_COMMAND_DRAIN, 0);
    if (FAILED(hr)) {
      Trace("encoder: drain failed (0x%08lx)", static_cast<unsigned long>(hr));
      return false;
    }
    const double startUs = NowUs();
    uint64_t dropped = 0;
    while (NowUs() - startUs < kDrainTimeoutUs) {
      ComPtr<IMFMediaEvent> event;
      hr = generator_->GetEvent(MF_EVENT_FLAG_NO_WAIT, &event);
      if (hr == MF_E_NO_EVENTS_AVAILABLE) {
        std::this_thread::sleep_for(std::chrono::milliseconds(1));
        continue;
      }
      if (FAILED(hr)) break;
      MediaEventType type = MEUnknown;
      event->GetType(&type);
      if (type == METransformDrainComplete) {
        Trace("encoder: drained (%llu outputs dropped, %.1f ms)", static_cast<unsigned long long>(dropped),
              (NowUs() - startUs) / 1000.0);
        return true;
      }
      if (type == METransformHaveOutput) {
        DrainOne(mft_.Get(), outputFlags_, outputSize_, false);
        dropped++;
      }
    }
    Trace("encoder: drain did not complete (0x%08lx)", static_cast<unsigned long>(hr));
    return false;
  }

  void Loop() {
    int credits = 0;
    // Where the time goes, traced every 2 s: from a frame going in to the next request for one,
    // from a frame going in to its output, and in handing the output on.
    double statsSinceUs = NowUs(), submittedUs = 0, requestWaitUs = 0, outputWaitUs = 0, drainUs = 0;
    uint64_t requests = 0, outputsSeen = 0, submits = 0;
    while (true) {
      if (NowUs() - statsSinceUs >= 2e6) {
        Trace("encoder timing: %llu in, %llu requests (%.1f ms after input), %llu out (%.1f ms after input, %.1f ms handing on)",
              static_cast<unsigned long long>(submits), static_cast<unsigned long long>(requests),
              requests ? requestWaitUs / 1000.0 / requests : 0.0, static_cast<unsigned long long>(outputsSeen),
              outputsSeen ? outputWaitUs / 1000.0 / outputsSeen : 0.0, outputsSeen ? drainUs / 1000.0 / outputsSeen : 0.0);
        statsSinceUs = NowUs();
        requestWaitUs = outputWaitUs = drainUs = 0;
        requests = outputsSeen = submits = 0;
      }
      // Events first: output to hand on, and how many frames the encoder will take.
      while (true) {
        ComPtr<IMFMediaEvent> event;
        HRESULT hr = generator_->GetEvent(MF_EVENT_FLAG_NO_WAIT, &event);
        if (hr == MF_E_NO_EVENTS_AVAILABLE) break;
        if (FAILED(hr)) {
          Fail("GetEvent", hr);
          break;
        }
        MediaEventType type = MEUnknown;
        event->GetType(&type);
        if (type == METransformNeedInput) {
          credits++;
          if (submittedUs) requestWaitUs += NowUs() - submittedUs, requests++;
        } else if (type == METransformHaveOutput) {
          double from = NowUs();
          if (submittedUs) outputWaitUs += from - submittedUs;
          DrainOne(mft_.Get(), outputFlags_, outputSize_);
          drainUs += NowUs() - from;
          outputsSeen++;
        } else if (type == MEError) {
          HRESULT status = S_OK;
          event->GetStatus(&status);
          Fail("MEError", status);
        }
      }
      if (uint32_t bitrate = bitrate_.exchange(0)) {
        SetCodecValue(codec_.Get(), CODECAPI_AVEncCommonMeanBitRate, bitrate);
      }
      ComPtr<ID3D11Texture2D> frame;
      double captureUs = 0;
      if (stopping()) Trace("encoder: run loop sees stop");
      {
        std::unique_lock<std::mutex> lock(slotMutex_);
        if (stop_) return;
        // A failed encoder takes nothing more; the stream replaces it (DisplayStream::Watch). It is
        // still drained on the way out: it may hold frames.
        if (failed_) {
          wake_.wait(lock, [this] { return stop_; });
          return;
        }
        if (credits > 0 && waiting_) {
          frame = std::move(waiting_);
          captureUs = waitingUs_;
        } else {
          // Media Foundation signals no handle for its events: poll them every millisecond.
          wake_.wait_for(lock, std::chrono::milliseconds(1));
          continue;
        }
      }
      if (keyframe_.exchange(false)) SetCodecValue(codec_.Get(), CODECAPI_AVEncVideoForceKeyFrame, 1);
      credits--;
      if (Submit(frame.Get(), captureUs)) {
        submitFailures_ = 0;
        submittedUs = NowUs();
        submits++;
      } else {
        // The encoder still wants a frame: the credit stays.
        credits++;
        if (++submitFailures_ >= kMaxSubmitFailures) Fail("ProcessInput", E_FAIL);
      }
    }
  }

  void Fail(const char *what, HRESULT hr) {
    if (!failed_.exchange(true)) Trace("encoder: %s failed (0x%08lx)", what, static_cast<unsigned long>(hr));
  }

  static constexpr int kMaxSubmitFailures = 30;
  // A frame takes the encoder milliseconds; a drain that takes this long is not going to finish.
  static constexpr double kDrainTimeoutUs = 1'000'000;
  int submitFailures_ = 0;
  // Written by the run thread before it ends, read after joining it.
  bool drained_ = false;

  bool stopping() {
    std::lock_guard<std::mutex> lock(slotMutex_);
    return stop_;
  }

  bool Submit(ID3D11Texture2D *nv12, double captureUs) {
    ComPtr<IMFMediaBuffer> buffer;
    ComPtr<IMFSample> sample;
    HRESULT hr = MFCreateDXGISurfaceBuffer(__uuidof(ID3D11Texture2D), nv12, 0, FALSE, &buffer);
    if (SUCCEEDED(hr)) hr = MFCreateSample(&sample);
    if (SUCCEEDED(hr)) hr = sample->AddBuffer(buffer.Get());
    if (FAILED(hr)) return false;
    sample->SetSampleTime(NextSampleTime(captureUs));
    sample->SetSampleDuration(kHnsPerSecond / config_.frameRate);
    return SUCCEEDED(mft_->ProcessInput(0, sample.Get(), 0));
  }

  EncoderConfig config_;
  ComPtr<IMFTransform> mft_;
  ComPtr<IMFDXGIDeviceManager> manager_;
  ComPtr<IMFMediaEventGenerator> generator_;
  ComPtr<IMFShutdown> shutdown_;
  DWORD outputFlags_ = 0;
  DWORD outputSize_ = 0;
  std::thread thread_;
  std::mutex slotMutex_;
  std::condition_variable wake_;
  bool stop_ = false;
  ComPtr<ID3D11Texture2D> waiting_;
  double waitingUs_ = 0;
  std::atomic<bool> keyframe_{false};
  std::atomic<uint32_t> bitrate_{0};
};

// Microsoft's software encoder, synchronous: each frame is copied back from the GPU and encoded on
// the calling thread.
class SoftwareEncoder final : public EncoderBase {
 public:
  explicit SoftwareEncoder(EncodedSink sink) : EncoderBase("Microsoft H264 Encoder MFT (software)", false, std::move(sink)) {}

  ~SoftwareEncoder() override {
    if (mft_) mft_->ProcessMessage(MFT_MESSAGE_NOTIFY_END_STREAMING, 0);
  }

  bool Open(ID3D11Device *device, const EncoderConfig &config, std::string &error) {
    EnsureMediaFoundation();
    device_ = device;
    device->GetImmediateContext(&context_);
    config_ = config;
    MFT_REGISTER_TYPE_INFO input{MFMediaType_Video, MFVideoFormat_NV12};
    MFT_REGISTER_TYPE_INFO output{MFMediaType_Video, MFVideoFormat_H264};
    IMFActivate **activates = nullptr;
    UINT32 count = 0;
    HRESULT hr = MFTEnumEx(MFT_CATEGORY_VIDEO_ENCODER, MFT_ENUM_FLAG_SYNCMFT | MFT_ENUM_FLAG_SORTANDFILTER, &input,
                           &output, &activates, &count);
    if (FAILED(hr) || count == 0) return error = "no software H.264 encoder", false;
    hr = activates[0]->ActivateObject(IID_PPV_ARGS(&mft_));
    for (UINT32 i = 0; i < count; i++) activates[i]->Release();
    CoTaskMemFree(activates);
    if (FAILED(hr)) return error = HrText("ActivateObject", hr), false;
    mft_.As(&codec_);
    ConfigureCodec(codec_.Get(), config);
    hr = SetVideoTypes(mft_.Get(), config);
    if (FAILED(hr)) return error = HrText("SetMediaType", hr), false;
    MFT_OUTPUT_STREAM_INFO info{};
    mft_->GetOutputStreamInfo(0, &info);
    outputFlags_ = info.dwFlags;
    outputSize_ = info.cbSize;

    D3D11_TEXTURE2D_DESC desc{};
    desc.Width = config.width;
    desc.Height = config.height;
    desc.MipLevels = 1;
    desc.ArraySize = 1;
    desc.Format = DXGI_FORMAT_NV12;
    desc.SampleDesc.Count = 1;
    desc.Usage = D3D11_USAGE_STAGING;
    desc.CPUAccessFlags = D3D11_CPU_ACCESS_READ;
    hr = device->CreateTexture2D(&desc, nullptr, &staging_);
    if (FAILED(hr)) return error = HrText("CreateTexture2D(staging)", hr), false;
    mft_->ProcessMessage(MFT_MESSAGE_NOTIFY_BEGIN_STREAMING, 0);
    mft_->ProcessMessage(MFT_MESSAGE_NOTIFY_START_OF_STREAM, 0);
    return true;
  }

  bool Encode(ID3D11Texture2D *nv12, double captureUs) override {
    const DWORD ySize = config_.width * config_.height;
    ComPtr<IMFMediaBuffer> buffer;
    if (FAILED(MFCreateMemoryBuffer(ySize * 3 / 2, &buffer))) return false;
    BYTE *out = nullptr;
    if (FAILED(buffer->Lock(&out, nullptr, nullptr))) return false;
    context_->CopyResource(staging_.Get(), nv12);
    D3D11_MAPPED_SUBRESOURCE mapped{};
    bool ok = SUCCEEDED(context_->Map(staging_.Get(), 0, D3D11_MAP_READ, 0, &mapped));
    if (ok) {
      const BYTE *src = static_cast<const BYTE *>(mapped.pData);
      // Luma rows, then the interleaved chroma rows that follow them in the mapping.
      for (int row = 0; row < config_.height; row++) {
        memcpy(out + row * config_.width, src + row * mapped.RowPitch, config_.width);
      }
      const BYTE *chroma = src + mapped.RowPitch * config_.height;
      for (int row = 0; row < config_.height / 2; row++) {
        memcpy(out + ySize + row * config_.width, chroma + row * mapped.RowPitch, config_.width);
      }
      context_->Unmap(staging_.Get(), 0);
    }
    buffer->Unlock();
    if (!ok) return false;
    buffer->SetCurrentLength(ySize * 3 / 2);
    ComPtr<IMFSample> sample;
    if (FAILED(MFCreateSample(&sample)) || FAILED(sample->AddBuffer(buffer.Get()))) return false;
    sample->SetSampleTime(NextSampleTime(captureUs));
    sample->SetSampleDuration(kHnsPerSecond / config_.frameRate);
    HRESULT hr = mft_->ProcessInput(0, sample.Get(), 0);
    if (hr == MF_E_NOTACCEPTING) {
      while (SUCCEEDED(DrainOne(mft_.Get(), outputFlags_, outputSize_))) {
      }
      hr = mft_->ProcessInput(0, sample.Get(), 0);
    }
    if (FAILED(hr)) return false;
    while (SUCCEEDED(DrainOne(mft_.Get(), outputFlags_, outputSize_))) {
    }
    return true;
  }

 private:
  ComPtr<IMFTransform> mft_;
  ComPtr<ID3D11Device> device_;
  ComPtr<ID3D11DeviceContext> context_;
  ComPtr<ID3D11Texture2D> staging_;
  EncoderConfig config_;
  DWORD outputFlags_ = 0;
  DWORD outputSize_ = 0;
};

}  // namespace

std::vector<HardwareEncoderInfo> ListHardwareEncoders() {
  std::vector<HardwareEncoderInfo> list;
  for (auto &activate : EnumHardware()) {
    HardwareEncoderInfo info;
    info.name = FriendlyName(activate.Get());
    UINT32 size = 0;
    if (SUCCEEDED(activate->GetBlobSize(MFT_ENUM_ADAPTER_LUID, &size)) && size == sizeof(LUID)) {
      info.hasAdapter = SUCCEEDED(activate->GetBlob(MFT_ENUM_ADAPTER_LUID, reinterpret_cast<UINT8 *>(&info.adapter),
                                                    sizeof(LUID), nullptr));
    }
    list.push_back(info);
  }
  return list;
}

std::unique_ptr<Encoder> OpenHardwareEncoder(size_t index, ID3D11Device *device, const EncoderConfig &config,
                                             EncodedSink sink, std::string &error) {
  auto activates = EnumHardware();
  if (index >= activates.size()) return error = "no such hardware encoder", nullptr;
  auto encoder = std::make_unique<HardwareEncoder>(FriendlyName(activates[index].Get()), std::move(sink));
  if (!encoder->Open(activates[index].Get(), device, config, error)) return nullptr;
  return encoder;
}

std::unique_ptr<Encoder> OpenSoftwareEncoder(ID3D11Device *device, const EncoderConfig &config, EncodedSink sink,
                                             std::string &error) {
  auto encoder = std::make_unique<SoftwareEncoder>(std::move(sink));
  if (!encoder->Open(device, config, error)) return nullptr;
  return encoder;
}

}  // namespace lobe
