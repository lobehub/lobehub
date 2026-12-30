#include "Duplication.h"

#include "Clock.h"
#include "Trace.h"

namespace lobe {

using Microsoft::WRL::ComPtr;

namespace {

// The output whose desktop holds (0, 0): the primary display.
bool IsPrimary(IDXGIOutput *output) {
  DXGI_OUTPUT_DESC desc{};
  if (FAILED(output->GetDesc(&desc)) || !desc.AttachedToDesktop) return false;
  return desc.DesktopCoordinates.left == 0 && desc.DesktopCoordinates.top == 0;
}

ComPtr<IDXGIOutput1> PrimaryOutput(IDXGIAdapter *adapter) {
  ComPtr<IDXGIOutput> output;
  for (UINT i = 0; adapter->EnumOutputs(i, &output) != DXGI_ERROR_NOT_FOUND; i++) {
    ComPtr<IDXGIOutput1> output1;
    if (IsPrimary(output.Get()) && SUCCEEDED(output.As(&output1))) return output1;
    output.Reset();
  }
  return nullptr;
}

}  // namespace

std::optional<LUID> DesktopDuplication::PrimaryAdapter() {
  ComPtr<IDXGIFactory1> factory;
  if (FAILED(CreateDXGIFactory1(IID_PPV_ARGS(&factory)))) return std::nullopt;
  ComPtr<IDXGIAdapter1> adapter;
  for (UINT i = 0; factory->EnumAdapters1(i, &adapter) != DXGI_ERROR_NOT_FOUND; i++) {
    if (PrimaryOutput(adapter.Get())) {
      DXGI_ADAPTER_DESC1 desc{};
      adapter->GetDesc1(&desc);
      return desc.AdapterLuid;
    }
    adapter.Reset();
  }
  return std::nullopt;
}

bool DesktopDuplication::Open(ID3D11Device *device, std::string &error) {
  duplication_.Reset();
  // Duplication works only from a thread on the desktop that takes input: a SYSTEM process has to
  // attach to it (and to the secure desktop when that is in front).
  if (HDESK input = OpenInputDesktop(0, FALSE, GENERIC_ALL)) {
    if (SetThreadDesktop(input)) {
      // The one the thread was on before is no longer used by it.
      if (desktop_) CloseDesktop(desktop_);
      desktop_ = input;
    } else {
      CloseDesktop(input);
    }
  }
  ComPtr<IDXGIDevice> dxgi;
  ComPtr<IDXGIAdapter> adapter;
  if (FAILED(device->QueryInterface(IID_PPV_ARGS(&dxgi))) || FAILED(dxgi->GetAdapter(&adapter))) {
    error = "no DXGI adapter";
    return false;
  }
  auto output = PrimaryOutput(adapter.Get());
  if (!output) {
    error = "the primary display is not on this adapter";
    return false;
  }
  // The desktop's own format: FP16 scRGB on an HDR display, which HdrToSdr tone-maps to SDR white
  // (asking for 8-bit there makes Windows clamp it: blown highlights, oversaturated colour), 8-bit
  // BGRA otherwise. Needs a per-monitor DPI aware process; older Windows takes the plain call.
  HRESULT hr = E_NOINTERFACE;
  ComPtr<IDXGIOutput5> output5;
  if (SUCCEEDED(output.As(&output5))) {
    DXGI_FORMAT formats[] = {DXGI_FORMAT_R16G16B16A16_FLOAT, DXGI_FORMAT_B8G8R8A8_UNORM};
    hr = output5->DuplicateOutput1(device, 0, 1, formats, &duplication_);
    Trace("duplication: DuplicateOutput1 0x%08lx", static_cast<unsigned long>(hr));
  }
  if (FAILED(hr)) hr = output->DuplicateOutput(device, &duplication_);
  if (FAILED(hr)) {
    char text[64];
    snprintf(text, sizeof(text), "DuplicateOutput failed (0x%08lx)", static_cast<unsigned long>(hr));
    error = text;
    return false;
  }
  return true;
}

DesktopDuplication::Result DesktopDuplication::Next(unsigned timeoutMs,
                                                    const std::function<void(ID3D11Texture2D *, double)> &onFrame) {
  if (!duplication_) return Result::Lost;
  DXGI_OUTDUPL_FRAME_INFO info{};
  ComPtr<IDXGIResource> resource;
  HRESULT hr = duplication_->AcquireNextFrame(timeoutMs, &info, &resource);
  if (hr == DXGI_ERROR_WAIT_TIMEOUT) return Result::Timeout;
  if (hr == DXGI_ERROR_ACCESS_LOST || hr == DXGI_ERROR_INVALID_CALL) {
    duplication_.Reset();
    return Result::Lost;
  }
  if (FAILED(hr)) return Result::Failed;
  Result result = Result::Timeout;
  // A frame with no present time moved only the pointer, which the viewer draws itself. The first one
  // after opening has none either, and its picture is black.
  if (info.LastPresentTime.QuadPart != 0) {
    ComPtr<ID3D11Texture2D> texture;
    if (SUCCEEDED(resource.As(&texture))) {
      LARGE_INTEGER frequency;
      QueryPerformanceFrequency(&frequency);
      onFrame(texture.Get(), static_cast<double>(info.LastPresentTime.QuadPart) * 1e6 / static_cast<double>(frequency.QuadPart));
      result = Result::Frame;
    }
  }
  duplication_->ReleaseFrame();
  return result;
}

void DesktopDuplication::Close() { duplication_.Reset(); }

}  // namespace lobe
