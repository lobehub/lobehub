#include "media/WindowsCursor.h"

#include <windows.h>
#include <objbase.h>
#include <shellscalingapi.h>
#include <wincodec.h>
#include <wrl/client.h>

#include <cstdio>
#include <map>
#include <mutex>
#include <vector>

namespace lobe::media {
namespace {

using Microsoft::WRL::ComPtr;

// The protocol's limits on a cursor message.
constexpr int kMaxCursorPixels = 512;
constexpr size_t kMaxPngBase64 = 262'144;

std::string Base64(const std::vector<uint8_t> &bytes) {
  static const char *alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  std::string out;
  out.reserve((bytes.size() + 2) / 3 * 4);
  for (size_t i = 0; i < bytes.size(); i += 3) {
    uint32_t chunk = static_cast<uint32_t>(bytes[i]) << 16;
    if (i + 1 < bytes.size()) chunk |= static_cast<uint32_t>(bytes[i + 1]) << 8;
    if (i + 2 < bytes.size()) chunk |= bytes[i + 2];
    out += alphabet[(chunk >> 18) & 63];
    out += alphabet[(chunk >> 12) & 63];
    out += i + 1 < bytes.size() ? alphabet[(chunk >> 6) & 63] : '=';
    out += i + 2 < bytes.size() ? alphabet[chunk & 63] : '=';
  }
  return out;
}

struct ComThread {
  ComThread() { CoInitializeEx(nullptr, COINIT_MULTITHREADED); }
};

std::optional<std::vector<uint8_t>> EncodePng(const std::vector<uint8_t> &bgra, int width, int height) {
  thread_local ComThread com;
  ComPtr<IWICImagingFactory> factory;
  if (FAILED(CoCreateInstance(CLSID_WICImagingFactory, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&factory)))) return std::nullopt;
  ComPtr<IStream> stream;
  if (FAILED(CreateStreamOnHGlobal(nullptr, TRUE, &stream))) return std::nullopt;
  ComPtr<IWICBitmapEncoder> encoder;
  if (FAILED(factory->CreateEncoder(GUID_ContainerFormatPng, nullptr, &encoder))) return std::nullopt;
  if (FAILED(encoder->Initialize(stream.Get(), WICBitmapEncoderNoCache))) return std::nullopt;
  ComPtr<IWICBitmapFrameEncode> frame;
  if (FAILED(encoder->CreateNewFrame(&frame, nullptr)) || FAILED(frame->Initialize(nullptr))) return std::nullopt;
  if (FAILED(frame->SetSize(width, height))) return std::nullopt;
  WICPixelFormatGUID format = GUID_WICPixelFormat32bppBGRA;
  if (FAILED(frame->SetPixelFormat(&format)) || format != GUID_WICPixelFormat32bppBGRA) return std::nullopt;
  if (FAILED(frame->WritePixels(height, width * 4, static_cast<UINT>(bgra.size()), const_cast<BYTE *>(bgra.data())))) return std::nullopt;
  if (FAILED(frame->Commit()) || FAILED(encoder->Commit())) return std::nullopt;
  HGLOBAL memory = nullptr;
  if (FAILED(GetHGlobalFromStream(stream.Get(), &memory))) return std::nullopt;
  STATSTG stat{};
  stream->Stat(&stat, STATFLAG_NONAME);
  auto *data = static_cast<const uint8_t *>(GlobalLock(memory));
  std::vector<uint8_t> png(data, data + stat.cbSize.QuadPart);
  GlobalUnlock(memory);
  return png;
}

// Draws the cursor on black and on white: what differs is how transparent each pixel is, which
// also covers monochrome cursors that have no alpha of their own. A pixel that inverts the screen
// (the text cursor's) is drawn opaque black, the way it shows on a light background.
std::vector<uint8_t> Render(HCURSOR cursor, int width, int height) {
  BITMAPINFO info{};
  info.bmiHeader.biSize = sizeof(info.bmiHeader);
  info.bmiHeader.biWidth = width;
  info.bmiHeader.biHeight = -height;
  info.bmiHeader.biPlanes = 1;
  info.bmiHeader.biBitCount = 32;
  info.bmiHeader.biCompression = BI_RGB;
  HDC screen = GetDC(nullptr);
  HDC dc = CreateCompatibleDC(screen);
  std::vector<uint8_t> onBlack, onWhite;
  for (int pass = 0; pass < 2; pass++) {
    void *bits = nullptr;
    HBITMAP bitmap = CreateDIBSection(dc, &info, DIB_RGB_COLORS, &bits, nullptr, 0);
    if (!bitmap) break;
    HGDIOBJ previous = SelectObject(dc, bitmap);
    size_t size = static_cast<size_t>(width) * height * 4;
    std::memset(bits, pass == 0 ? 0x00 : 0xff, size);
    DrawIconEx(dc, 0, 0, cursor, width, height, 0, nullptr, DI_NORMAL);
    GdiFlush();
    auto *pixels = static_cast<uint8_t *>(bits);
    (pass == 0 ? onBlack : onWhite).assign(pixels, pixels + size);
    SelectObject(dc, previous);
    DeleteObject(bitmap);
  }
  DeleteDC(dc);
  ReleaseDC(nullptr, screen);
  std::vector<uint8_t> out(static_cast<size_t>(width) * height * 4, 0);
  if (onBlack.size() != out.size() || onWhite.size() != out.size()) return {};
  for (size_t i = 0; i < out.size(); i += 4) {
    int alpha = 255;
    bool inverts = false;
    for (int c = 0; c < 3; c++) {
      int difference = onWhite[i + c] - onBlack[i + c];
      if (difference < 0) inverts = true;
      alpha = std::min(alpha, 255 - std::max(0, difference));
    }
    if (inverts) {
      out[i] = out[i + 1] = out[i + 2] = 0;
      out[i + 3] = 255;
      continue;
    }
    out[i + 3] = static_cast<uint8_t>(alpha);
    for (int c = 0; c < 3; c++) {
      // On black a pixel shows its colour times its alpha: undo that.
      out[i + c] = alpha == 0 ? 0 : static_cast<uint8_t>(std::min(255, onBlack[i + c] * 255 / alpha));
    }
  }
  return out;
}

std::string IdOf(const std::vector<uint8_t> &pixels, int hotX, int hotY) {
  uint64_t hash = 1469598103934665603ull;
  auto mix = [&](uint8_t byte) {
    hash ^= byte;
    hash *= 1099511628211ull;
  };
  for (uint8_t byte : pixels) mix(byte);
  for (int value : {hotX, hotY}) {
    for (int shift = 0; shift < 32; shift += 8) mix(static_cast<uint8_t>(value >> shift));
  }
  char text[17];
  std::snprintf(text, sizeof(text), "%016llx", static_cast<unsigned long long>(hash));
  return text;
}

double PrimaryScale() {
  HMONITOR monitor = MonitorFromPoint(POINT{0, 0}, MONITOR_DEFAULTTOPRIMARY);
  UINT dpiX = USER_DEFAULT_SCREEN_DPI, dpiY = USER_DEFAULT_SCREEN_DPI;
  if (FAILED(GetDpiForMonitor(monitor, MDT_EFFECTIVE_DPI, &dpiX, &dpiY)) || dpiX == 0) dpiX = USER_DEFAULT_SCREEN_DPI;
  return static_cast<double>(dpiX) / USER_DEFAULT_SCREEN_DPI;
}

std::optional<stream::CursorShape> Shape(HCURSOR cursor) {
  ICONINFO icon{};
  if (!GetIconInfo(cursor, &icon)) return std::nullopt;
  BITMAP bitmap{};
  int width = 0, height = 0;
  if (icon.hbmColor && GetObject(icon.hbmColor, sizeof(bitmap), &bitmap)) {
    width = bitmap.bmWidth;
    height = bitmap.bmHeight;
  } else if (icon.hbmMask && GetObject(icon.hbmMask, sizeof(bitmap), &bitmap)) {
    // A monochrome cursor's mask holds the AND and the XOR halves one above the other.
    width = bitmap.bmWidth;
    height = bitmap.bmHeight / 2;
  }
  int hotX = static_cast<int>(icon.xHotspot), hotY = static_cast<int>(icon.yHotspot);
  if (icon.hbmColor) DeleteObject(icon.hbmColor);
  if (icon.hbmMask) DeleteObject(icon.hbmMask);
  if (width <= 0 || height <= 0) return std::nullopt;
  auto pixels = Render(cursor, width, height);
  if (pixels.empty()) return std::nullopt;
  auto png = EncodePng(pixels, width, height);
  if (!png) return std::nullopt;
  std::string base64 = Base64(*png);
  double scale = PrimaryScale();
  stream::CursorShape shape{IdOf(pixels, hotX, hotY), base64, width / scale, height / scale, hotX / scale, hotY / scale};
  if (shape.width > kMaxCursorPixels || shape.height > kMaxCursorPixels || base64.size() > kMaxPngBase64) return std::nullopt;
  return shape;
}

}  // namespace

std::optional<stream::CursorShape> ReadCursor() {
  CURSORINFO info{};
  info.cbSize = sizeof(info);
  if (!GetCursorInfo(&info) || !(info.flags & CURSOR_SHOWING) || !info.hCursor) return std::nullopt;
  static std::mutex mutex;
  static std::map<HCURSOR, stream::CursorShape> cache;
  std::lock_guard<std::mutex> lock(mutex);
  if (auto it = cache.find(info.hCursor); it != cache.end()) return it->second;
  auto shape = Shape(info.hCursor);
  // Handles are few (the system's cursors and an app's own); a runaway app is capped.
  if (shape && cache.size() < 256) cache[info.hCursor] = *shape;
  return shape;
}

}  // namespace lobe::media
