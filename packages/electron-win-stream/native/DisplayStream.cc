#include "DisplayStream.h"
#include "OpaqueBounds.h"

// clang-format off
#include <unknwn.h>
#include <windows.h>
// clang-format on
#include <d3d11_4.h>
#include <dxgi1_2.h>
#include <windows.graphics.capture.interop.h>
#include <windows.graphics.directx.direct3d11.interop.h>
#include <winrt/Windows.Foundation.h>
#include <winrt/Windows.Foundation.Metadata.h>
#include <winrt/Windows.Graphics.Capture.h>
#include <winrt/Windows.Graphics.DirectX.Direct3D11.h>
#include <winrt/Windows.Graphics.DirectX.h>
#include <winrt/Windows.Security.Authorization.AppCapabilityAccess.h>
#include <wrl/client.h>

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <condition_variable>
#include <future>
#include <mutex>
#include <stdexcept>
#include <thread>
#include <tuple>
#include <utility>

#include "Clock.h"
#include "Duplication.h"
#include "HdrToSdr.h"
#include "Encoder.h"
#include "Trace.h"

using Microsoft::WRL::ComPtr;
namespace wgc = winrt::Windows::Graphics::Capture;
namespace wgd = winrt::Windows::Graphics::DirectX;

namespace lobe {
namespace {

constexpr size_t kRingSize = 6;
// A hardware encoder that has not produced a frame this long after its first input is given up for
// the next one, ending with the software encoder.
constexpr double kFirstOutputTimeoutUs = 1'500'000;
constexpr auto kWatchInterval = std::chrono::milliseconds(50);
// A keyframe asked for while the screen is still is made from the last frame after this long.
constexpr double kKeyframeRepeatUs = 50'000;
// A window whose picture has not come this long after its capture started (or after it changed
// size) has its capture started again: starting gives a picture at once, and a window that does not
// repaint (a menu drawn by DirectComposition) would otherwise never give one.
constexpr double kRestartCaptureUs = 250'000;
constexpr int kMaxCaptureRestarts = 3;
// A window still this long gets its last picture once more as a keyframe at kSharpBitrate: the
// picture it shows was encoded at its share of the bitrate, and nothing would improve it later.
constexpr double kStillUs = 400'000;
constexpr uint32_t kSharpBitrate = 12'000'000;
// An encoder whose output stops for this long while frames keep arriving is replaced.
constexpr double kStallUs = 2'000'000;
constexpr double kStallWindowUs = 200'000;
// The largest window picture when the caller sets no bound: what hardware H.264 encoders all take.
constexpr int kMaxWindowWidth = 3840;
constexpr int kMaxWindowHeight = 2160;

// The picture size for a window of `width` × `height` pixels: the same, or scaled down to fit the
// bound keeping its shape; even, as NV12 needs.
std::pair<int, int> FitWindow(int width, int height, int boundWidth, int boundHeight) {
  int maxWidth = boundWidth > 0 ? boundWidth : kMaxWindowWidth;
  int maxHeight = boundHeight > 0 ? boundHeight : kMaxWindowHeight;
  double scale = std::min({1.0, static_cast<double>(maxWidth) / std::max(1, width), static_cast<double>(maxHeight) / std::max(1, height)});
  int w = std::max(2, static_cast<int>(width * scale) & ~1);
  int h = std::max(2, static_cast<int>(height * scale) & ~1);
  return {w, h};
}

// A string as the inside of a JSON string literal; encoder names and system messages are text.
std::string JsonEscape(const std::string &text) {
  std::string escaped;
  for (unsigned char c : text) {
    if (c == '"' || c == '\\') {
      escaped.push_back('\\');
      escaped.push_back(static_cast<char>(c));
    } else if (c < 0x20) {
      char code[8];
      snprintf(code, sizeof(code), "\\u%04x", c);
      escaped += code;
    } else {
      escaped.push_back(static_cast<char>(c));
    }
  }
  return escaped;
}

std::string HrText(const char *what, HRESULT hr) {
  char buffer[96];
  snprintf(buffer, sizeof(buffer), "%s failed (0x%08lx)", what, static_cast<unsigned long>(hr));
  return buffer;
}

ComPtr<ID3D11Device> CreateDevice(const LUID *adapterLuid) {
  ComPtr<IDXGIAdapter1> adapter;
  if (adapterLuid) {
    ComPtr<IDXGIFactory4> factory;
    if (SUCCEEDED(CreateDXGIFactory1(IID_PPV_ARGS(&factory)))) {
      factory->EnumAdapterByLuid(*adapterLuid, IID_PPV_ARGS(&adapter));
    }
  }
  const D3D_FEATURE_LEVEL levels[] = {D3D_FEATURE_LEVEL_11_1, D3D_FEATURE_LEVEL_11_0, D3D_FEATURE_LEVEL_10_1};
  ComPtr<ID3D11Device> device;
  UINT flags = D3D11_CREATE_DEVICE_BGRA_SUPPORT | D3D11_CREATE_DEVICE_VIDEO_SUPPORT;
  HRESULT hr = D3D11CreateDevice(adapter.Get(), adapter ? D3D_DRIVER_TYPE_UNKNOWN : D3D_DRIVER_TYPE_HARDWARE, nullptr,
                                 flags, levels, ARRAYSIZE(levels), D3D11_SDK_VERSION, &device, nullptr, nullptr);
  if (FAILED(hr)) return nullptr;
  // Media Foundation and the capture threads use the device too.
  ComPtr<ID3D10Multithread> multithread;
  if (SUCCEEDED(device.As(&multithread))) multithread->SetMultithreadProtected(TRUE);
  return device;
}

}  // namespace

class DisplayStreamImpl {
 public:
  DisplayStreamImpl(const DisplayStreamOptions &options, FrameSink frames, EventSink events)
      : options_(options), frames_(std::move(frames)), events_(std::move(events)) {}

  ~DisplayStreamImpl() { Close(); }

  // Runs on a thread of its own in the multithreaded apartment that WinRT capture needs.
  void Start() {
    std::promise<std::string> started;
    auto result = started.get_future();
    worker_ = std::thread([this, &started] {
      // Nothing may escape this thread: an exception would end the whole process.
      std::string error;
      try {
        winrt::init_apartment(winrt::apartment_type::multi_threaded);
        error = Setup();
      } catch (const winrt::hresult_error &e) {
        error = HrText("Windows.Graphics.Capture", e.code());
      } catch (const std::exception &e) {
        error = std::string("capture setup: ") + e.what();
      } catch (...) {
        error = "capture setup failed";
      }
      started.set_value(error);
      if (!error.empty()) return;
      Watch();
      Teardown();
    });
    std::string error = result.get();
    if (!error.empty()) {
      closing_ = true;
      if (worker_.joinable()) worker_.join();
      throw std::runtime_error(error);
    }
  }

  void Close() {
    if (closing_.exchange(true)) {
      if (worker_.joinable() && worker_.get_id() != std::this_thread::get_id()) worker_.join();
      return;
    }
    watchCv_.notify_all();
    if (worker_.joinable()) worker_.join();
  }

  void RequestKeyframe() {
    keyframeAskedUs_ = NowUs();
    std::lock_guard<std::mutex> lock(encodeMutex_);
    if (encoder_) encoder_->RequestKeyframe();
  }

  void SetBitrate(uint32_t bitrate) {
    std::lock_guard<std::mutex> lock(encodeMutex_);
    options_.bitrate = bitrate;
    // Raised for a sharper still picture: the new rate applies with the next frame.
    if (encoder_ && !sharpRaised_) encoder_->SetBitrate(bitrate);
  }

  DisplayStreamStats Stats() {
    DisplayStreamStats stats;
    stats.encoderDropped = encoderDropped_.load();
    stats.queueDropped = queueDropped_.load();
    std::lock_guard<std::mutex> lock(encodeMutex_);
    if (encoder_) {
      stats.encoder = encoder_->name();
      stats.hardware = encoder_->hardware();
    }
    return stats;
  }

 private:
  std::string Setup() {
    if (options_.duplication) return SetupDuplication();
    if (!wgc::GraphicsCaptureSession::IsSupported()) return "screen capture needs Windows 10 version 1903 or later";
    auto interop = winrt::get_activation_factory<wgc::GraphicsCaptureItem, IGraphicsCaptureItemInterop>();
    if (options_.window) {
      // Encoded at the window's own size: the bound is kept for when it changes.
      boundWidth_ = options_.width;
      boundHeight_ = options_.height;
      HRESULT hr = interop->CreateForWindow(reinterpret_cast<HWND>(static_cast<uintptr_t>(options_.window)),
                                            winrt::guid_of<wgc::GraphicsCaptureItem>(), winrt::put_abi(item_));
      if (FAILED(hr)) return HrText("CreateForWindow", hr);
      auto size = item_.Size();
      std::tie(options_.width, options_.height) = FitWindow(size.Width, size.Height, boundWidth_, boundHeight_);
      Trace("setup: window %dx%d, encoded at %dx%d", size.Width, size.Height, options_.width, options_.height);
    }
    outWidth_ = options_.width;
    outHeight_ = options_.height;
    hardware_ = ListHardwareEncoders();
    Trace("setup: %zu hardware encoders", hardware_.size());
    std::string error = OpenEncoder();
    if (!error.empty()) return error;
    Trace("setup: encoder %s", encoder_->name().c_str());

    ComPtr<IDXGIDevice> dxgi;
    device_.As(&dxgi);
    winrt::com_ptr<::IInspectable> inspectable;
    HRESULT hr = CreateDirect3D11DeviceFromDXGIDevice(dxgi.Get(), inspectable.put());
    if (FAILED(hr)) return HrText("CreateDirect3D11DeviceFromDXGIDevice", hr);
    winrtDevice_ = inspectable.as<wgd::Direct3D11::IDirect3DDevice>();

    if (!options_.window) {
      HMONITOR monitor = MonitorFromPoint(POINT{0, 0}, MONITOR_DEFAULTTOPRIMARY);
      hr = interop->CreateForMonitor(monitor, winrt::guid_of<wgc::GraphicsCaptureItem>(), winrt::put_abi(item_));
      if (FAILED(hr)) return HrText("CreateForMonitor", hr);
    }
    bool window = options_.window != 0;
    item_.Closed([this, window](auto &&, auto &&) { Stopped(window ? "The window was closed" : "The display is no longer available"); });

    captureSize_ = item_.Size();
    pool_ = wgc::Direct3D11CaptureFramePool::CreateFreeThreaded(
        winrtDevice_, wgd::DirectXPixelFormat::B8G8R8A8UIntNormalized, 2, captureSize_);
    pool_.FrameArrived([this](auto &&sender, auto &&) { OnFrame(sender); });
    session_ = pool_.CreateCaptureSession(item_);
    if (winrt::Windows::Foundation::Metadata::ApiInformation::IsPropertyPresent(
            L"Windows.Graphics.Capture.GraphicsCaptureSession", L"IsCursorCaptureEnabled")) {
      session_.IsCursorCaptureEnabled(options_.cursor);
    }
    // The yellow capture border stays on a display: it tells the person at this PC that the screen is
    // streamed. A window goes without (the publisher shows its own notice): it would be in the picture.
    if (window) HideBorder();
    session_.StartCapture();
    if (window) awaitingUs_ = NowUs();
    return {};
  }

  // A new pool and session on the same item, at the size it has now: its first frame comes at once,
  // whether or not the window paints again. (A pool takes one session in its life.)
  void RestartCapture(double now) {
    captureRestarts_++;
    awaitingUs_ = now;
    Trace("capture: no picture yet, starting again (%d)", captureRestarts_);
    try {
      if (session_) session_.Close();
      if (pool_) pool_.Close();
      {
        std::lock_guard<std::mutex> lock(gpuMutex_);
        processor_.Reset();
        captureSize_ = item_.Size();
      }
      pool_ = wgc::Direct3D11CaptureFramePool::CreateFreeThreaded(
          winrtDevice_, wgd::DirectXPixelFormat::B8G8R8A8UIntNormalized, 2, captureSize_);
      pool_.FrameArrived([this](auto &&sender, auto &&) { OnFrame(sender); });
      session_ = pool_.CreateCaptureSession(item_);
      if (winrt::Windows::Foundation::Metadata::ApiInformation::IsPropertyPresent(
              L"Windows.Graphics.Capture.GraphicsCaptureSession", L"IsCursorCaptureEnabled")) {
        session_.IsCursorCaptureEnabled(options_.cursor);
      }
      HideBorder();
      session_.StartCapture();
    } catch (const winrt::hresult_error &e) {
      Trace("capture: starting again failed (0x%08lx)", static_cast<unsigned long>(e.code()));
    }
  }

  // Windows 11 asks for borderless access first; one without the API just keeps its border.
  void HideBorder() {
    using winrt::Windows::Foundation::Metadata::ApiInformation;
    try {
      if (ApiInformation::IsTypePresent(L"Windows.Graphics.Capture.GraphicsCaptureAccess")) {
        wgc::GraphicsCaptureAccess::RequestAccessAsync(wgc::GraphicsCaptureAccessKind::Borderless).get();
      }
      if (ApiInformation::IsPropertyPresent(L"Windows.Graphics.Capture.GraphicsCaptureSession", L"IsBorderRequired")) {
        session_.IsBorderRequired(false);
      }
    } catch (const winrt::hresult_error &e) {
      Trace("setup: the capture border stays (0x%08lx)", static_cast<unsigned long>(e.code()));
    }
  }

  // One pixel from the middle of `texture`, as text: for the trace only.
  std::string SamplePixel(ID3D11Texture2D *texture) {
    D3D11_TEXTURE2D_DESC desc{};
    texture->GetDesc(&desc);
    D3D11_TEXTURE2D_DESC staging = desc;
    staging.Width = staging.Height = 1;
    staging.BindFlags = 0;
    staging.MiscFlags = 0;
    staging.Usage = D3D11_USAGE_STAGING;
    staging.CPUAccessFlags = D3D11_CPU_ACCESS_READ;
    ComPtr<ID3D11Texture2D> copy;
    if (FAILED(device_->CreateTexture2D(&staging, nullptr, &copy))) return "?";
    D3D11_BOX box{desc.Width / 2, desc.Height / 2, 0, desc.Width / 2 + 1, desc.Height / 2 + 1, 1};
    context_->CopySubresourceRegion(copy.Get(), 0, 0, 0, 0, texture, 0, &box);
    D3D11_MAPPED_SUBRESOURCE mapped{};
    if (FAILED(context_->Map(copy.Get(), 0, D3D11_MAP_READ, 0, &mapped))) return "?";
    char text[96];
    if (desc.Format == DXGI_FORMAT_R16G16B16A16_FLOAT) {
      auto *half = static_cast<const uint16_t *>(mapped.pData);
      auto toFloat = [](uint16_t h) {
        int exponent = (h >> 10) & 31, mantissa = h & 1023;
        float value = exponent == 0 ? mantissa / 1024.0f / 16384.0f : (1 + mantissa / 1024.0f) * powf(2.0f, exponent - 15.0f);
        return (h & 0x8000) ? -value : value;
      };
      snprintf(text, sizeof(text), "%.3f %.3f %.3f", toFloat(half[0]), toFloat(half[1]), toFloat(half[2]));
    } else {
      auto *bytes = static_cast<const uint8_t *>(mapped.pData);
      snprintf(text, sizeof(text), "bgra %u %u %u %u", bytes[0], bytes[1], bytes[2], bytes[3]);
    }
    context_->Unmap(copy.Get(), 0);
    return text;
  }

  // Duplication runs on the adapter the display is on, with that adapter's encoder when it has one.
  std::string SetupDuplication() {
    auto adapter = DesktopDuplication::PrimaryAdapter();
    if (!adapter) return "no display to capture";
    if (!AdoptDevice(CreateDevice(&*adapter))) return "no Direct3D 11 device on the display's adapter";
    outWidth_ = options_.width;
    outHeight_ = options_.height;
    hardware_ = ListHardwareEncoders();
    Trace("setup: %zu hardware encoders (duplication)", hardware_.size());
    std::string error = OpenEncoder();
    if (!error.empty()) return error;
    Trace("setup: encoder %s", encoder_->name().c_str());
    if (!duplication_.Open(device_.Get(), error)) return error;
    duplicating_ = std::thread([this] { Duplicate(); });
    return {};
  }

  // Reopening every 200 ms: about 15 s of the desktop not coming back.
  static constexpr int kMaxFailedReopens = 75;

  void Duplicate() {
    uint64_t acquired = 0, timeouts = 0;
    int failedReopens = 0;
    // Duplication sees only what Windows draws: a still desktop sends nothing, not even a first
    // picture. Have every window repaint so the viewer gets one, now and after every reopen.
    uint64_t repaintAt = 2;
    // Duplication delivers a frame on every refresh that changed something: 144 Hz and more on a
    // gaming display. Taking each one costs a full-desktop copy (and, on HDR, a tone-mapping pass)
    // that the encoder, set up for the stream's frame rate, mostly drops. So the next frame is
    // asked for only when one is due: Windows keeps the changes in between, and the frame it hands
    // over then is the whole desktop as it is at that moment. It is copied and scaled while held,
    // and encoded once released so Windows is not kept waiting on the encoder.
    const double intervalUs = 1e6 / std::max(1, options_.frameRate);
    // When the next frame is due: counted from when the last one was asked for, so the time it
    // takes to arrive and be converted does not stretch the interval.
    double dueUs = 0;
    double rateSinceUs = NowUs(), heldUs = 0;
    uint64_t submitted = 0, rateAcquired = 0, rateOutputs = 0, rateEncoderDropped = 0, rateQueueDropped = 0;
    while (!closing_) {
      double now = NowUs();
      if (now < dueUs) {
        std::this_thread::sleep_for(std::chrono::microseconds(static_cast<int64_t>(dueUs - now)));
        continue;
      }
      // Late by more than a frame (a still desktop, a slow one): start counting again from now.
      dueUs = std::max(dueUs + intervalUs, now);
      ID3D11Texture2D *ready = nullptr;
      double readyUs = 0;
      auto result = duplication_.Next(100, [&](ID3D11Texture2D *texture, double captureUs) {
        if (acquired++ == 0) {
          D3D11_TEXTURE2D_DESC desc{};
          texture->GetDesc(&desc);
          Trace("duplication: first frame %ux%u format %d centre %s", desc.Width, desc.Height, static_cast<int>(desc.Format),
                SamplePixel(texture).c_str());
        }
        D3D11_TEXTURE2D_DESC desc{};
        texture->GetDesc(&desc);
        if (desc.Format == DXGI_FORMAT_R16G16B16A16_FLOAT) {
          // An HDR desktop: tone it down to SDR first, as Windows.Graphics.Capture would.
          std::lock_guard<std::mutex> lock(gpuMutex_);
          texture = hdr_.Convert(device_.Get(), context_.Get(), texture);
          if (acquired == 1) Trace("duplication: converted centre %s", texture ? SamplePixel(texture).c_str() : "none");
        }
        double convertFrom = NowUs();
        ready = texture ? Convert(texture) : nullptr;
        if (ready) WaitForGpu();
        heldUs += NowUs() - convertFrom;
        readyUs = captureUs;
        if (!ready) Trace("duplication: could not convert the frame");
      });
      if (ready) {
        Encode(ready, readyUs);
        submitted++;
      }
      if (NowUs() - rateSinceUs >= 2e6) {
        Trace("rate: %llu acquired (%.1f ms converting each) %llu submitted, encoder took %llu, dropped %llu at the encoder %llu at the sink",
              static_cast<unsigned long long>(acquired - rateAcquired),
              acquired > rateAcquired ? heldUs / 1000.0 / static_cast<double>(acquired - rateAcquired) : 0.0,
              static_cast<unsigned long long>(submitted),
              static_cast<unsigned long long>(encoder_ ? encoder_->outputs() - rateOutputs : 0),
              static_cast<unsigned long long>(encoderDropped_.load() - rateEncoderDropped),
              static_cast<unsigned long long>(queueDropped_.load() - rateQueueDropped));
        rateSinceUs = NowUs();
        rateAcquired = acquired;
        rateOutputs = encoder_ ? encoder_->outputs() : 0;
        rateEncoderDropped = encoderDropped_.load();
        rateQueueDropped = queueDropped_.load();
        submitted = 0;
        heldUs = 0;
      }
      if (result == DesktopDuplication::Result::Timeout && ++timeouts % 20 == 0)
        Trace("duplication: %llu frames, %llu timeouts", static_cast<unsigned long long>(acquired), static_cast<unsigned long long>(timeouts));
      if (result == DesktopDuplication::Result::Frame) repaintAt = 0;
      if (result == DesktopDuplication::Result::Timeout && repaintAt && timeouts >= repaintAt) {
        Trace("duplication: no picture yet; asking windows to repaint");
        RedrawWindow(nullptr, nullptr, nullptr, RDW_INVALIDATE | RDW_ERASE | RDW_ALLCHILDREN);
        repaintAt = timeouts + 30;
      }
      if (result == DesktopDuplication::Result::Lost || result == DesktopDuplication::Result::Failed)
        Trace("duplication: %s", result == DesktopDuplication::Result::Lost ? "lost" : "failed");
      if (result == DesktopDuplication::Result::Lost || result == DesktopDuplication::Result::Failed) {
        // A mode change or another desktop in front: reopen until it works again. A device the
        // driver took away (a driver update, a GPU reset) never comes back, and neither does
        // anything still failing after a while: the viewer is told instead of left on a frozen picture.
        std::string error;
        std::this_thread::sleep_for(std::chrono::milliseconds(200));
        if (closing_) break;
        if (FAILED(device_->GetDeviceRemovedReason())) {
          Stopped("The graphics driver of the streamed PC restarted");
          break;
        }
        if (duplication_.Open(device_.Get(), error)) {
          Trace("duplication: reopened");
          failedReopens = 0;
          hdr_.Refresh();
          repaintAt = timeouts + 2;
          RequestKeyframe();
        } else if (++failedReopens >= kMaxFailedReopens) {
          Stopped("The screen of the streamed PC can no longer be captured: " + error);
          break;
        }
      }
    }
  }

  // The next hardware encoder that can be configured (on a device on its adapter), else software.
  std::string OpenEncoder() {
    EncoderConfig config{options_.width, options_.height, options_.frameRate, options_.bitrate};
    auto sink = [this](EncodedOutput &&out) { OnEncoded(std::move(out)); };
    std::string lastError;
    while (nextHardware_ < hardware_.size()) {
      size_t index = nextHardware_++;
      const auto &info = hardware_[index];
      // Capture and encoding share one device: an encoder on another adapter than the one chosen
      // first is skipped.
      ComPtr<ID3D11Device> device;
      if (device_) {
        LUID current = AdapterLuid(device_.Get());
        if (info.hasAdapter && (info.adapter.LowPart != current.LowPart || info.adapter.HighPart != current.HighPart)) {
          continue;
        }
        device = device_;
      } else {
        device = CreateDevice(info.hasAdapter ? &info.adapter : nullptr);
      }
      if (!device) continue;
      std::string error;
      auto encoder = OpenHardwareEncoder(index, device.Get(), config, sink, error);
      if (encoder) {
        if (!AdoptDevice(device)) continue;
        std::lock_guard<std::mutex> lock(encodeMutex_);
        encoder_ = std::move(encoder);
        encoderIndex_ = index;
        return {};
      }
      lastError = info.name + ": " + error;
    }
    if (!device_ && !AdoptDevice(CreateDevice(nullptr))) return "no Direct3D 11 device";
    std::string error;
    auto encoder = OpenSoftwareEncoder(device_.Get(), config, sink, error);
    if (!encoder) return lastError.empty() ? error : lastError + "; software: " + error;
    std::lock_guard<std::mutex> lock(encodeMutex_);
    encoder_ = std::move(encoder);
    encoderIndex_ = hardware_.size();
    return {};
  }

  // A window changed size: the same encoder again at the new picture size, with a ring to match.
  // Holds the encode lock throughout so no frame of the old size reaches the new encoder (the watch
  // re-encodes the last frame under it); the GPU lock is taken inside it, never the other way round.
  void Resize(int width, int height) {
    std::lock_guard<std::mutex> open(openMutex_);
    std::unique_ptr<Encoder> old;
    {
      std::lock_guard<std::mutex> lock(encodeMutex_);
      old = std::move(encoder_);
      lastNv12_ = nullptr;
      firstInputUs_ = 0;
      std::lock_guard<std::mutex> gpu(gpuMutex_);
      processor_.Reset();
      for (size_t i = 0; i < kRingSize; i++) {
        outputViews_[i].Reset();
        nv12_[i].Reset();
      }
      options_.width = width;
      options_.height = height;
      outWidth_ = width;
      outHeight_ = height;
    }
    old.reset();
    nextHardware_ = encoderIndex_;
    std::string error = OpenEncoder();
    if (!error.empty()) {
      Stopped("The video encoder stopped: " + error);
      return;
    }
    Trace("resize: encoding at %dx%d", width, height);
  }

  // The first device chosen stays: capture is set up on it.
  bool AdoptDevice(ComPtr<ID3D11Device> device) {
    if (!device) return false;
    if (device_) return device_.Get() == device.Get();
    device_ = device;
    device_->GetImmediateContext(&context_);
    device_.As(&videoDevice_);
    context_.As(&videoContext_);
    return videoDevice_ && videoContext_;
  }

  static LUID AdapterLuid(ID3D11Device *device) {
    ComPtr<IDXGIDevice> dxgi;
    ComPtr<IDXGIAdapter> adapter;
    DXGI_ADAPTER_DESC desc{};
    if (SUCCEEDED(device->QueryInterface(IID_PPV_ARGS(&dxgi))) && SUCCEEDED(dxgi->GetAdapter(&adapter))) {
      adapter->GetDesc(&desc);
    }
    return desc.AdapterLuid;
  }

  void OnFrame(const wgc::Direct3D11CaptureFramePool &sender) {
    // A frame of a pool closed meanwhile (the capture started again) is let go.
    try {
      OnFrameOf(sender);
    } catch (const winrt::hresult_error &e) {
      Trace("capture: frame of a closed pool (0x%08lx)", static_cast<unsigned long>(e.code()));
    }
  }

  void OnFrameOf(const wgc::Direct3D11CaptureFramePool &sender) {
    auto frame = sender.TryGetNextFrame();
    if (!frame || closing_) return;
    double captureUs = static_cast<double>(frame.SystemRelativeTime().count()) / 10.0;
    auto size = frame.ContentSize();
    if (size.Width != captureSize_.Width || size.Height != captureSize_.Height) {
      captureSize_ = size;
      {
        std::lock_guard<std::mutex> lock(gpuMutex_);
        processor_.Reset();
        sender.Recreate(winrtDevice_, wgd::DirectXPixelFormat::B8G8R8A8UIntNormalized, 2, size);
      }
      if (options_.window) {
        // A trimmed window is sized by what it draws, frame by frame.
        if (!options_.trim) {
          auto [width, height] = FitWindow(size.Width, size.Height, boundWidth_, boundHeight_);
          if (width != outWidth_.load() || height != outHeight_.load()) Resize(width, height);
        }
        // This frame was of the old pool, and capture sends the next only when the window changes:
        // a program done painting would leave the viewer without a picture at the new size. Ask for
        // a repaint (posted, never waited on); Watch starts the capture again if none comes.
        awaitingUs_ = NowUs();
        RedrawWindow(reinterpret_cast<HWND>(static_cast<uintptr_t>(options_.window)), nullptr, nullptr,
                     RDW_INVALIDATE | RDW_FRAME | RDW_ALLCHILDREN);
      }
      return;
    }
    auto access = frame.Surface().as<::Windows::Graphics::DirectX::Direct3D11::IDirect3DDxgiInterfaceAccess>();
    ComPtr<ID3D11Texture2D> texture;
    if (FAILED(access->GetInterface(IID_PPV_ARGS(&texture)))) return;
    RECT drawn{};
    const RECT *crop = nullptr;
    if (options_.trim) {
      PixelRect bounds = DrawnBounds(texture.Get(), size.Width, size.Height);
      if (bounds.empty()) return;
      if (bounds.width != outWidth_.load() || bounds.height != outHeight_.load()) Resize(bounds.width, bounds.height);
      trimX_ = bounds.x;
      trimY_ = bounds.y;
      drawn = {bounds.x, bounds.y, bounds.x + bounds.width, bounds.y + bounds.height};
      crop = &drawn;
    }
    ID3D11Texture2D *nv12 = Convert(texture.Get(), crop);
    if (nv12) WaitForGpu();
    frame.Close();
    if (!nv12) return;
    Encode(nv12, captureUs);
  }

  void Encode(ID3D11Texture2D *nv12, double captureUs) {
    std::lock_guard<std::mutex> lock(encodeMutex_);
    lastNv12_ = nv12;
    lastFrameUs_ = NowUs();
    awaitingUs_ = 0;
    captureRestarts_ = 0;
    sharpened_ = false;
    if (!encoder_) return;
    if (sharpRaised_) {
      sharpRaised_ = false;
      encoder_->SetBitrate(options_.bitrate);
    }
    if (!encoder_->Encode(nv12, captureUs)) encoderDropped_++;
    if (firstInputUs_ == 0) firstInputUs_ = NowUs();
  }

  // Waits until the GPU has done the work queued so far: the frame's copy, tone mapping and
  // scaling. Handed to the encoder still pending, a frame waited behind that work inside the
  // encoder, with the GPU at the low clock a quiet desktop leaves it at: about 40 ms a frame at 4K,
  // so it took 11 frames a second of 33. Done here it takes 3.5 ms and the encoder takes them all.
  // It also keeps a ring texture from being rewritten while an earlier frame is still read from it.
  void WaitForGpu() {
    std::unique_lock<std::mutex> lock(gpuMutex_);
    if (!gpuDone_) {
      D3D11_QUERY_DESC desc{D3D11_QUERY_EVENT, 0};
      if (FAILED(device_->CreateQuery(&desc, &gpuDone_))) return;
    }
    context_->End(gpuDone_.Get());
    context_->Flush();
    const double giveUpUs = NowUs() + 100000;
    BOOL done = FALSE;
    while (context_->GetData(gpuDone_.Get(), &done, sizeof(done), 0) == S_FALSE) {
      if (NowUs() > giveUpUs) return;
      lock.unlock();
      std::this_thread::sleep_for(std::chrono::microseconds(250));
      lock.lock();
    }
  }

  // Copies the captured BGRA frame and scales it into the next NV12 texture of the ring.
  // The window's part that is not see-through, read from its picture's alpha (a staging copy: menus
  // and tooltips are small). The whole picture when it cannot be read.
  PixelRect DrawnBounds(ID3D11Texture2D *captured, int width, int height) {
    std::lock_guard<std::mutex> lock(gpuMutex_);
    D3D11_TEXTURE2D_DESC desc{};
    captured->GetDesc(&desc);
    width = std::min<int>(width, static_cast<int>(desc.Width));
    height = std::min<int>(height, static_cast<int>(desc.Height));
    PixelRect whole{0, 0, width & ~1, height & ~1};
    D3D11_TEXTURE2D_DESC have{};
    if (staging_) staging_->GetDesc(&have);
    if (!staging_ || have.Width != desc.Width || have.Height != desc.Height) {
      staging_.Reset();
      D3D11_TEXTURE2D_DESC want = desc;
      want.Usage = D3D11_USAGE_STAGING;
      want.BindFlags = 0;
      want.CPUAccessFlags = D3D11_CPU_ACCESS_READ;
      want.MiscFlags = 0;
      if (FAILED(device_->CreateTexture2D(&want, nullptr, &staging_))) return whole;
    }
    context_->CopyResource(staging_.Get(), captured);
    D3D11_MAPPED_SUBRESOURCE mapped{};
    if (FAILED(context_->Map(staging_.Get(), 0, D3D11_MAP_READ, 0, &mapped))) return whole;
    PixelRect bounds = OpaqueBounds(static_cast<const uint8_t *>(mapped.pData), mapped.RowPitch, width, height);
    context_->Unmap(staging_.Get(), 0);
    return bounds;
  }

  // `source`: the part of the picture to encode (a trimmed window's), at one pixel per pixel.
  ID3D11Texture2D *Convert(ID3D11Texture2D *captured, const RECT *source = nullptr) {
    std::lock_guard<std::mutex> lock(gpuMutex_);
    D3D11_TEXTURE2D_DESC desc{};
    captured->GetDesc(&desc);
    if (!processor_ || desc.Width != inputWidth_ || desc.Height != inputHeight_) {
      if (!CreateProcessor(desc.Width, desc.Height)) return nullptr;
    }
    videoContext_->VideoProcessorSetStreamSourceRect(processor_.Get(), 0, source ? TRUE : FALSE, source);
    context_->CopyResource(bgra_.Get(), captured);
    size_t slot = ring_++ % kRingSize;
    D3D11_VIDEO_PROCESSOR_STREAM stream{};
    stream.Enable = TRUE;
    stream.pInputSurface = inputView_.Get();
    HRESULT hr = videoContext_->VideoProcessorBlt(processor_.Get(), outputViews_[slot].Get(), 0, 1, &stream);
    return SUCCEEDED(hr) ? nv12_[slot].Get() : nullptr;
  }

  bool CreateProcessor(UINT width, UINT height) {
    processor_.Reset();
    inputView_.Reset();
    bgra_.Reset();
    D3D11_VIDEO_PROCESSOR_CONTENT_DESC content{};
    content.InputFrameFormat = D3D11_VIDEO_FRAME_FORMAT_PROGRESSIVE;
    content.InputFrameRate = {static_cast<UINT>(options_.frameRate), 1};
    content.InputWidth = width;
    content.InputHeight = height;
    content.OutputFrameRate = content.InputFrameRate;
    content.OutputWidth = options_.width;
    content.OutputHeight = options_.height;
    content.Usage = D3D11_VIDEO_USAGE_OPTIMAL_QUALITY;
    if (FAILED(videoDevice_->CreateVideoProcessorEnumerator(&content, &enumerator_))) return false;
    if (FAILED(videoDevice_->CreateVideoProcessor(enumerator_.Get(), 0, &processor_))) return false;

    D3D11_TEXTURE2D_DESC desc{};
    desc.Width = width;
    desc.Height = height;
    desc.MipLevels = 1;
    desc.ArraySize = 1;
    desc.Format = DXGI_FORMAT_B8G8R8A8_UNORM;
    desc.SampleDesc.Count = 1;
    desc.BindFlags = D3D11_BIND_RENDER_TARGET | D3D11_BIND_SHADER_RESOURCE;
    if (FAILED(device_->CreateTexture2D(&desc, nullptr, &bgra_))) return false;
    D3D11_VIDEO_PROCESSOR_INPUT_VIEW_DESC inputDesc{};
    inputDesc.ViewDimension = D3D11_VPIV_DIMENSION_TEXTURE2D;
    if (FAILED(videoDevice_->CreateVideoProcessorInputView(bgra_.Get(), enumerator_.Get(), &inputDesc, &inputView_))) {
      return false;
    }

    if (!nv12_[0]) {
      D3D11_TEXTURE2D_DESC out{};
      out.Width = options_.width;
      out.Height = options_.height;
      out.MipLevels = 1;
      out.ArraySize = 1;
      out.Format = DXGI_FORMAT_NV12;
      out.SampleDesc.Count = 1;
      out.BindFlags = D3D11_BIND_RENDER_TARGET | D3D11_BIND_VIDEO_ENCODER;
      for (size_t i = 0; i < kRingSize; i++) {
        if (FAILED(device_->CreateTexture2D(&out, nullptr, &nv12_[i]))) {
          out.BindFlags = D3D11_BIND_RENDER_TARGET;
          if (FAILED(device_->CreateTexture2D(&out, nullptr, &nv12_[i]))) return false;
        }
      }
    }
    D3D11_VIDEO_PROCESSOR_OUTPUT_VIEW_DESC outputDesc{};
    outputDesc.ViewDimension = D3D11_VPOV_DIMENSION_TEXTURE2D;
    for (size_t i = 0; i < kRingSize; i++) {
      outputViews_[i].Reset();
      if (FAILED(videoDevice_->CreateVideoProcessorOutputView(nv12_[i].Get(), enumerator_.Get(), &outputDesc,
                                                               &outputViews_[i]))) {
        return false;
      }
    }

    // Full-range RGB in, BT.709 limited-range YCbCr out.
    ComPtr<ID3D11VideoContext1> context1;
    if (SUCCEEDED(videoContext_.As(&context1))) {
      context1->VideoProcessorSetStreamColorSpace1(processor_.Get(), 0, DXGI_COLOR_SPACE_RGB_FULL_G22_NONE_P709);
      context1->VideoProcessorSetOutputColorSpace1(processor_.Get(), DXGI_COLOR_SPACE_YCBCR_STUDIO_G22_LEFT_P709);
    } else {
      D3D11_VIDEO_PROCESSOR_COLOR_SPACE in{};
      D3D11_VIDEO_PROCESSOR_COLOR_SPACE out{};
      out.YCbCr_Matrix = 1;
      out.Nominal_Range = D3D11_VIDEO_PROCESSOR_NOMINAL_RANGE_16_235;
      videoContext_->VideoProcessorSetStreamColorSpace(processor_.Get(), 0, &in);
      videoContext_->VideoProcessorSetOutputColorSpace(processor_.Get(), &out);
    }
    videoContext_->VideoProcessorSetStreamAutoProcessingMode(processor_.Get(), 0, FALSE);
    inputWidth_ = width;
    inputHeight_ = height;
    return true;
  }

  void OnEncoded(EncodedOutput &&out) {
    if (closing_ || !frames_) return;
    VideoFrameOut frame;
    frame.unit = AnnexBToAvcc(out.annexB.data(), out.annexB.size());
    frame.unit.key = frame.unit.key || out.key;
    frame.captureUs = out.captureUs;
    frame.encodedUs = out.encodedUs;
    frame.offsetX = trimX_.load();
    frame.offsetY = trimY_.load();
    frame.width = outWidth_.load();
    frame.height = outHeight_.load();
    if (frame.unit.data.empty()) return;
    // A frame the caller could not take leaves the viewer decoding against a reference it never
    // got, with no gap in the RTP sequence to notice: a keyframe repairs it.
    if (!frames_(std::move(frame))) {
      queueDropped_++;
      keyframeSoon_ = true;
    }
  }

  // Falls back from a hardware encoder that stays silent, and re-encodes the last frame for a
  // keyframe asked for while the screen is still.
  void Watch() {
    std::unique_lock<std::mutex> lock(watchMutex_);
    while (!closing_) {
      watchCv_.wait_for(lock, kWatchInterval);
      if (closing_) break;
      double now = NowUs();
      bool silent = false;
      bool broken = false;
      {
        std::lock_guard<std::mutex> encodeLock(encodeMutex_);
        if (encoder_) {
          silent = encoder_->hardware() && encoder_->outputs() == 0 && firstInputUs_ > 0 &&
                   now - firstInputUs_ > kFirstOutputTimeoutUs;
          // Frames keep coming but nothing has come out for a while: a driver reset or an encoder
          // error the encoder did not report.
          bool stalled = encoder_->outputs() > 0 && now - lastFrameUs_.load() < kStallWindowUs &&
                         now - encoder_->lastOutputUs() > kStallUs;
          broken = encoder_->failed() || stalled;
        }
      }
      if (silent || broken) Fallback();
      // Capture's own Closed event can come late or not at all for a destroyed window.
      if (options_.window && !IsWindow(reinterpret_cast<HWND>(static_cast<uintptr_t>(options_.window)))) Stopped("The window was closed");
      if (keyframeSoon_.exchange(false)) RequestKeyframe();
      double asked = keyframeAskedUs_.load();
      if (asked > 0 && now - asked > kKeyframeRepeatUs && lastFrameUs_ < asked) EncodeLast(asked, now);
      if (!options_.window) continue;
      double awaiting = awaitingUs_.load();
      if (awaiting > 0 && now - awaiting > kRestartCaptureUs && captureRestarts_ < kMaxCaptureRestarts) RestartCapture(now);
      if (awaiting == 0 && !sharpened_ && lastFrameUs_ > 0 && now - lastFrameUs_ > kStillUs) Sharpen(now);
    }
  }

  // The last picture once more, as a keyframe at a high rate, for a window that has stopped changing.
  // The rate stays up until the next frame (an encoder may apply it a frame late).
  void Sharpen(double now) {
    std::lock_guard<std::mutex> lock(encodeMutex_);
    ID3D11Texture2D *last = lastNv12_.load();
    sharpened_ = true;
    if (!last || !encoder_ || options_.bitrate >= kSharpBitrate) return;
    sharpRaised_ = true;
    encoder_->SetBitrate(kSharpBitrate);
    encoder_->RequestKeyframe();
    lastFrameUs_ = now;
    if (!encoder_->Encode(last, now)) encoderDropped_++;
  }

  // The last frame again, for a keyframe asked for while the picture is still. Read under the encode
  // lock: a window's resize drops the ring it points into.
  void EncodeLast(double asked, double now) {
    std::lock_guard<std::mutex> lock(encodeMutex_);
    ID3D11Texture2D *last = lastNv12_.load();
    if (!last || keyframeAskedUs_.load() != asked) return;
    keyframeAskedUs_ = 0;
    lastFrameUs_ = now;
    if (encoder_ && !encoder_->Encode(last, now)) encoderDropped_++;
  }

  void Fallback() {
    std::lock_guard<std::mutex> open(openMutex_);
    std::unique_ptr<Encoder> old;
    {
      std::lock_guard<std::mutex> lock(encodeMutex_);
      old = std::move(encoder_);
      firstInputUs_ = 0;
    }
    std::string failed = old ? old->name() : "";
    bool wasHardware = old && old->hardware();
    Trace("fallback: %s produced no output", failed.c_str());
    old.reset();
    // Nothing comes after the software encoder: the stream ends rather than freezing.
    if (!wasHardware) {
      Stopped("The video encoder stopped: " + failed);
      return;
    }
    std::string error = OpenEncoder();
    if (!error.empty()) {
      Stopped("The video encoder stopped: " + error);
      return;
    }
    RequestKeyframe();
    if (events_) events_("{\"type\":\"encoder-fallback\",\"from\":\"" + JsonEscape(failed) + "\"}");
  }

  void Stopped(const std::string &message) {
    if (stoppedSent_.exchange(true) || !events_) return;
    events_("{\"type\":\"stopped\",\"message\":\"" + JsonEscape(message) + "\"}");
  }

  void Teardown() {
    Trace("teardown: closing capture");
    if (duplicating_.joinable()) duplicating_.join();
    duplication_.Close();
    try {
      if (session_) session_.Close();
      if (pool_) pool_.Close();
    } catch (...) {
    }
    Trace("teardown: capture closed, releasing encoder");
    session_ = nullptr;
    pool_ = nullptr;
    item_ = nullptr;
    std::lock_guard<std::mutex> lock(encodeMutex_);
    encoder_.reset();
    Trace("teardown: done");
  }

  DisplayStreamOptions options_;
  FrameSink frames_;
  EventSink events_;
  std::thread worker_;
  std::atomic<bool> closing_{false};
  std::atomic<bool> stoppedSent_{false};
  std::mutex watchMutex_;
  std::condition_variable watchCv_;

  std::vector<HardwareEncoderInfo> hardware_;
  size_t nextHardware_ = 0;
  // Which of hardware_ is encoding; hardware_.size() for the software encoder.
  size_t encoderIndex_ = 0;
  // A window's bound (DisplayStreamOptions width × height) and the size it is encoded at now.
  int boundWidth_ = 0;
  int boundHeight_ = 0;
  std::atomic<int> outWidth_{0};
  std::atomic<int> outHeight_{0};
  // Taken first by whatever replaces the encoder (a resize, a fallback): one at a time.
  std::mutex openMutex_;
  ComPtr<ID3D11Device> device_;
  ComPtr<ID3D11DeviceContext> context_;
  ComPtr<ID3D11VideoDevice> videoDevice_;
  ComPtr<ID3D11VideoContext> videoContext_;
  wgd::Direct3D11::IDirect3DDevice winrtDevice_{nullptr};
  wgc::GraphicsCaptureItem item_{nullptr};
  wgc::Direct3D11CaptureFramePool pool_{nullptr};
  wgc::GraphicsCaptureSession session_{nullptr};
  winrt::Windows::Graphics::SizeInt32 captureSize_{};
  DesktopDuplication duplication_;
  HdrToSdr hdr_;
  std::thread duplicating_;

  std::mutex gpuMutex_;
  ComPtr<ID3D11VideoProcessorEnumerator> enumerator_;
  ComPtr<ID3D11VideoProcessor> processor_;
  ComPtr<ID3D11Texture2D> bgra_;
  ComPtr<ID3D11VideoProcessorInputView> inputView_;
  ComPtr<ID3D11Texture2D> nv12_[kRingSize];
  ComPtr<ID3D11Query> gpuDone_;
  ComPtr<ID3D11VideoProcessorOutputView> outputViews_[kRingSize];
  UINT inputWidth_ = 0;
  UINT inputHeight_ = 0;
  size_t ring_ = 0;
  std::atomic<ID3D11Texture2D *> lastNv12_{nullptr};
  std::atomic<bool> keyframeSoon_{false};
  std::atomic<double> lastFrameUs_{0};

  std::mutex encodeMutex_;
  std::unique_ptr<Encoder> encoder_;
  double firstInputUs_ = 0;
  std::atomic<double> keyframeAskedUs_{0};
  std::atomic<uint64_t> encoderDropped_{0};
  // A trimmed window: where its drawn part starts, and the copy its alpha is read from.
  std::atomic<int> trimX_{0};
  std::atomic<int> trimY_{0};
  ComPtr<ID3D11Texture2D> staging_;
  // A window's capture waiting for its first picture (or its first at a new size) since then.
  std::atomic<double> awaitingUs_{0};
  int captureRestarts_ = 0;
  // A still window's last picture has been sent sharper; the rate is raised until the next frame.
  std::atomic<bool> sharpened_{false};
  bool sharpRaised_ = false;

 public:
  // Frames the addon could not hand to JavaScript (its queue was full).
  std::atomic<uint64_t> queueDropped_{0};
};

DisplayStream::DisplayStream(const DisplayStreamOptions &options, FrameSink frames, EventSink events)
    : impl_(std::make_unique<DisplayStreamImpl>(options, std::move(frames), std::move(events))) {
  impl_->Start();
}

DisplayStream::~DisplayStream() {
  if (impl_) impl_->Close();
}

void DisplayStream::RequestKeyframe() { impl_->RequestKeyframe(); }
void DisplayStream::SetBitrate(uint32_t bitrate) { impl_->SetBitrate(bitrate); }
DisplayStreamStats DisplayStream::Stats() const { return impl_->Stats(); }
void DisplayStream::Close() { impl_->Close(); }

}  // namespace lobe
