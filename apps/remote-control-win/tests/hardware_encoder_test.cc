#include <gtest/gtest.h>

#include <d3d11.h>
#include <dxgi1_4.h>
#include <wrl/client.h>

#include <atomic>
#include <cstdio>
#include <chrono>
#include <thread>
#include <vector>

#include "Clock.h"
#include "Encoder.h"

using Microsoft::WRL::ComPtr;
using namespace std::chrono_literals;

namespace {

ComPtr<ID3D11Device> DeviceOn(const lobe::HardwareEncoderInfo &info) {
  ComPtr<IDXGIAdapter1> adapter;
  if (info.hasAdapter) {
    ComPtr<IDXGIFactory4> factory;
    if (SUCCEEDED(CreateDXGIFactory1(IID_PPV_ARGS(&factory)))) factory->EnumAdapterByLuid(info.adapter, IID_PPV_ARGS(&adapter));
  }
  ComPtr<ID3D11Device> device;
  UINT flags = D3D11_CREATE_DEVICE_BGRA_SUPPORT | D3D11_CREATE_DEVICE_VIDEO_SUPPORT;
  if (FAILED(D3D11CreateDevice(adapter.Get(), adapter ? D3D_DRIVER_TYPE_UNKNOWN : D3D_DRIVER_TYPE_HARDWARE, nullptr, flags,
                               nullptr, 0, D3D11_SDK_VERSION, &device, nullptr, nullptr))) {
    return nullptr;
  }
  ComPtr<ID3D10Multithread> multithread;
  if (SUCCEEDED(device.As(&multithread))) multithread->SetMultithreadProtected(TRUE);
  return device;
}

// An NV12 frame of noise, so every frame costs the encoder real work.
ComPtr<ID3D11Texture2D> NoiseFrame(ID3D11Device *device, int width, int height, uint32_t seed) {
  std::vector<uint8_t> pixels(static_cast<size_t>(width) * height * 3 / 2);
  for (auto &pixel : pixels) {
    seed = seed * 1664525u + 1013904223u;
    pixel = static_cast<uint8_t>(seed >> 24);
  }
  D3D11_TEXTURE2D_DESC desc{};
  desc.Width = width;
  desc.Height = height;
  desc.MipLevels = 1;
  desc.ArraySize = 1;
  desc.Format = DXGI_FORMAT_NV12;
  desc.SampleDesc.Count = 1;
  desc.BindFlags = D3D11_BIND_RENDER_TARGET | D3D11_BIND_VIDEO_ENCODER;
  D3D11_SUBRESOURCE_DATA data{pixels.data(), static_cast<UINT>(width), 0};
  ComPtr<ID3D11Texture2D> texture;
  if (FAILED(device->CreateTexture2D(&desc, &data, &texture))) {
    desc.BindFlags = D3D11_BIND_RENDER_TARGET;
    if (FAILED(device->CreateTexture2D(&desc, &data, &texture))) return nullptr;
  }
  return texture;
}

}  // namespace

// A capture is closed and reopened for every Remote Desktop attempt and every replaced viewer, so the
// hardware encoder is released many times with frames still inside it. NVIDIA's MFT, released like
// that, later crashed the publisher from one of its own work-queue callbacks (a use after free in
// nvEncMFTH264x). Frames go in from a capture-like thread right up to the release.
TEST(HardwareEncoder, IsReleasedSafelyWithFramesInFlight) {
  auto encoders = lobe::ListHardwareEncoders();
  if (encoders.empty()) GTEST_SKIP() << "no hardware H.264 encoder";
  auto device = DeviceOn(encoders[0]);
  if (!device) GTEST_SKIP() << "no Direct3D 11 device on " << encoders[0].name;

  // 4K, as the publisher streams it: a frame takes the encoder long enough to still be inside it.
  constexpr int kWidth = 3840, kHeight = 2160;
  std::vector<ComPtr<ID3D11Texture2D>> frames;
  for (uint32_t i = 0; i < 6; i++) {
    frames.push_back(NoiseFrame(device.Get(), kWidth, kHeight, i + 1));
    ASSERT_NE(frames.back(), nullptr);
  }

  constexpr int kRounds = 40;
  uint64_t outputs = 0;
  int inFlight = 0;
  for (int round = 0; round < kRounds; round++) {
    std::atomic<uint64_t> got{0};
    std::atomic<bool> released{false};
    std::atomic<bool> lateOutput{false};
    std::string error;
    auto encoder = lobe::OpenHardwareEncoder(0, device.Get(), {kWidth, kHeight, 60, 20'000'000},
                                             [&](lobe::EncodedOutput &&) {
                                               if (released) lateOutput = true;
                                               got++;
                                             },
                                             error);
    if (!encoder && round == 0) GTEST_SKIP() << encoders[0].name << ": " << error;
    ASSERT_NE(encoder, nullptr) << "round " << round << ": " << error;
    // From no time at all (released while starting up) to long enough for a few dozen frames.
    const auto feedFor = std::chrono::milliseconds((round % 8) * 15);
    std::thread feeder([&] {
      const auto until = std::chrono::steady_clock::now() + feedFor;
      size_t i = 0;
      do {
        encoder->Encode(frames[i++ % frames.size()].Get(), lobe::NowUs());
        if (i % 10 == 0) encoder->RequestKeyframe();
        std::this_thread::yield();
      } while (std::chrono::steady_clock::now() < until);
    });
    feeder.join();
    if (encoder->inputs() > encoder->outputs()) inFlight++;
    encoder.reset();
    released = true;
    EXPECT_FALSE(lateOutput) << "output after the encoder was released, round " << round;
    outputs += got;
  }
  // The rounds that fed it for a while got pictures out: it was really encoding when released.
  EXPECT_GT(outputs, 0u);
  // And some releases came with frames still inside it, the case that crashed.
  EXPECT_GT(inFlight, 0);
  std::printf("%d of %d releases had frames in flight\n", inFlight, kRounds);
  // Long enough for a callback left behind by the last release to run, and crash, here.
  std::this_thread::sleep_for(500ms);
}
