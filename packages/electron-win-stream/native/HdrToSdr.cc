#include "HdrToSdr.h"

#include <windows.h>
#include <d3dcompiler.h>

#include <vector>

namespace lobe {

using Microsoft::WRL::ComPtr;

namespace {

const char kShader[] = R"(
Texture2D source : register(t0);
SamplerState linearSampler : register(s0);
cbuffer Constants : register(b0) { float scale; float3 unused; };
struct Vertex { float4 position : SV_Position; float2 uv : TEXCOORD; };
Vertex vs(uint id : SV_VertexID) {
  Vertex v;
  v.uv = float2((id << 1) & 2, id & 2);
  v.position = float4(v.uv * float2(2, -2) + float2(-1, 1), 0, 1);
  return v;
}
float3 encode(float3 l) {
  return l <= 0.0031308 ? 12.92 * l : 1.055 * pow(l, 1.0 / 2.4) - 0.055;
}
float4 ps(Vertex v) : SV_Target {
  float3 c = saturate(source.Sample(linearSampler, v.uv).rgb * scale);
  return float4(encode(c), 1);
}
)";

// 80 nits / SDR white: scRGB 1.0 is 80 nits, and SDR content sits at the white level Windows sets.
float SdrScale() {
  UINT32 paths = 0, modes = 0;
  if (GetDisplayConfigBufferSizes(QDC_ONLY_ACTIVE_PATHS, &paths, &modes) != ERROR_SUCCESS) return 1.0f;
  std::vector<DISPLAYCONFIG_PATH_INFO> pathInfo(paths);
  std::vector<DISPLAYCONFIG_MODE_INFO> modeInfo(modes);
  if (QueryDisplayConfig(QDC_ONLY_ACTIVE_PATHS, &paths, pathInfo.data(), &modes, modeInfo.data(), nullptr) != ERROR_SUCCESS) return 1.0f;
  for (UINT32 i = 0; i < paths; i++) {
    const auto &path = pathInfo[i];
    UINT32 sourceMode = path.sourceInfo.modeInfoIdx;
    if (sourceMode >= modes || modeInfo[sourceMode].infoType != DISPLAYCONFIG_MODE_INFO_TYPE_SOURCE) continue;
    const auto &position = modeInfo[sourceMode].sourceMode.position;
    if (position.x != 0 || position.y != 0) continue;
    DISPLAYCONFIG_SDR_WHITE_LEVEL white{};
    white.header.type = DISPLAYCONFIG_DEVICE_INFO_GET_SDR_WHITE_LEVEL;
    white.header.size = sizeof(white);
    white.header.adapterId = path.targetInfo.adapterId;
    white.header.id = path.targetInfo.id;
    if (DisplayConfigGetDeviceInfo(&white.header) == ERROR_SUCCESS && white.SDRWhiteLevel > 0)
      return 1000.0f / static_cast<float>(white.SDRWhiteLevel);
  }
  return 1.0f;
}

}  // namespace

bool HdrToSdr::Prepare(ID3D11Device *device, UINT width, UINT height) {
  if (!vertex_) {
    ComPtr<ID3DBlob> vs, ps;
    if (FAILED(D3DCompile(kShader, sizeof(kShader) - 1, nullptr, nullptr, nullptr, "vs", "vs_4_0", 0, 0, &vs, nullptr)) ||
        FAILED(D3DCompile(kShader, sizeof(kShader) - 1, nullptr, nullptr, nullptr, "ps", "ps_4_0", 0, 0, &ps, nullptr)) ||
        FAILED(device->CreateVertexShader(vs->GetBufferPointer(), vs->GetBufferSize(), nullptr, &vertex_)) ||
        FAILED(device->CreatePixelShader(ps->GetBufferPointer(), ps->GetBufferSize(), nullptr, &pixel_))) {
      vertex_.Reset();
      return false;
    }
    D3D11_SAMPLER_DESC sampler{};
    sampler.Filter = D3D11_FILTER_MIN_MAG_MIP_POINT;
    sampler.AddressU = sampler.AddressV = sampler.AddressW = D3D11_TEXTURE_ADDRESS_CLAMP;
    D3D11_BUFFER_DESC buffer{};
    buffer.ByteWidth = 16;
    buffer.Usage = D3D11_USAGE_DEFAULT;
    buffer.BindFlags = D3D11_BIND_CONSTANT_BUFFER;
    if (FAILED(device->CreateSamplerState(&sampler, &sampler_)) || FAILED(device->CreateBuffer(&buffer, nullptr, &constants_))) {
      vertex_.Reset();
      return false;
    }
  }
  if (!output_ || width != width_ || height != height_) {
    output_.Reset();
    target_.Reset();
    D3D11_TEXTURE2D_DESC desc{};
    desc.Width = width;
    desc.Height = height;
    desc.MipLevels = 1;
    desc.ArraySize = 1;
    desc.Format = DXGI_FORMAT_B8G8R8A8_UNORM;
    desc.SampleDesc.Count = 1;
    desc.BindFlags = D3D11_BIND_RENDER_TARGET | D3D11_BIND_SHADER_RESOURCE;
    if (FAILED(device->CreateTexture2D(&desc, nullptr, &output_)) ||
        FAILED(device->CreateRenderTargetView(output_.Get(), nullptr, &target_)))
      return false;
    width_ = width;
    height_ = height;
  }
  return true;
}

ID3D11Texture2D *HdrToSdr::Convert(ID3D11Device *device, ID3D11DeviceContext *context, ID3D11Texture2D *source) {
  D3D11_TEXTURE2D_DESC desc{};
  source->GetDesc(&desc);
  if (!Prepare(device, desc.Width, desc.Height)) return nullptr;
  // Duplication's surface cannot be read by a shader directly: sample a copy.
  D3D11_TEXTURE2D_DESC copied{};
  if (copy_) copy_->GetDesc(&copied);
  if (!copy_ || copied.Width != desc.Width || copied.Height != desc.Height || copied.Format != desc.Format) {
    copy_.Reset();
    view_.Reset();
    D3D11_TEXTURE2D_DESC copyDesc = desc;
    copyDesc.BindFlags = D3D11_BIND_SHADER_RESOURCE;
    copyDesc.MiscFlags = 0;
    copyDesc.CPUAccessFlags = 0;
    copyDesc.Usage = D3D11_USAGE_DEFAULT;
    if (FAILED(device->CreateTexture2D(&copyDesc, nullptr, &copy_)) || FAILED(device->CreateShaderResourceView(copy_.Get(), nullptr, &view_))) {
      copy_.Reset();
      view_.Reset();
      return nullptr;
    }
  }
  ComPtr<ID3D11ShaderResourceView> view = view_;
  context->CopyResource(copy_.Get(), source);
  if (scale_ == 0) scale_ = SdrScale();
  float constants[4] = {scale_, 0, 0, 0};
  context->UpdateSubresource(constants_.Get(), 0, nullptr, constants, 0, 0);
  D3D11_VIEWPORT viewport{0, 0, static_cast<float>(desc.Width), static_cast<float>(desc.Height), 0, 1};
  ID3D11RenderTargetView *targets[] = {target_.Get()};
  ID3D11ShaderResourceView *views[] = {view.Get()};
  ID3D11SamplerState *samplers[] = {sampler_.Get()};
  ID3D11Buffer *buffers[] = {constants_.Get()};
  context->OMSetRenderTargets(1, targets, nullptr);
  context->RSSetViewports(1, &viewport);
  context->IASetInputLayout(nullptr);
  context->IASetPrimitiveTopology(D3D11_PRIMITIVE_TOPOLOGY_TRIANGLELIST);
  context->VSSetShader(vertex_.Get(), nullptr, 0);
  context->PSSetShader(pixel_.Get(), nullptr, 0);
  context->PSSetShaderResources(0, 1, views);
  context->PSSetSamplers(0, 1, samplers);
  context->PSSetConstantBuffers(0, 1, buffers);
  context->Draw(3, 0);
  ID3D11ShaderResourceView *none[] = {nullptr};
  context->PSSetShaderResources(0, 1, none);
  context->OMSetRenderTargets(0, nullptr, nullptr);
  return output_.Get();
}

}  // namespace lobe
