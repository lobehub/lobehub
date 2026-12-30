#pragma once

#include <d3d11.h>
#include <wrl/client.h>

namespace lobe {

// An HDR desktop's FP16 scRGB picture as 8-bit sRGB, with SDR white (Windows' "SDR content
// brightness") at full scale, so it looks as SDR apps do on that display. Desktop Duplication hands
// over FP16 on an HDR display when asked for it (DesktopDuplication does).
class HdrToSdr {
 public:
  // The converted picture, valid until the next call; null when the GPU work cannot be set up.
  ID3D11Texture2D *Convert(ID3D11Device *device, ID3D11DeviceContext *context, ID3D11Texture2D *source);
  // Reads the primary display's SDR white level again (after a mode change).
  void Refresh() { scale_ = 0; }

 private:
  bool Prepare(ID3D11Device *device, UINT width, UINT height);

  float scale_ = 0;
  UINT width_ = 0;
  UINT height_ = 0;
  Microsoft::WRL::ComPtr<ID3D11VertexShader> vertex_;
  Microsoft::WRL::ComPtr<ID3D11PixelShader> pixel_;
  Microsoft::WRL::ComPtr<ID3D11SamplerState> sampler_;
  Microsoft::WRL::ComPtr<ID3D11Buffer> constants_;
  Microsoft::WRL::ComPtr<ID3D11Texture2D> output_;
  // A shader-readable copy of the source (Duplication's surface cannot be sampled), kept per size.
  Microsoft::WRL::ComPtr<ID3D11Texture2D> copy_;
  Microsoft::WRL::ComPtr<ID3D11ShaderResourceView> view_;
  Microsoft::WRL::ComPtr<ID3D11RenderTargetView> target_;
};

}  // namespace lobe
