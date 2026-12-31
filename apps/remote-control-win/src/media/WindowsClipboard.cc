#include "media/WindowsClipboard.h"

#include <objbase.h>
#include <wincodec.h>
#include <wrl/client.h>

#include <future>
#include <memory>
#include <string>
#include <vector>

namespace lobe {

using Microsoft::WRL::ComPtr;
using stream::ClipboardContent;

namespace {

constexpr UINT kRunTask = WM_APP + 1;
constexpr auto kTimeout = std::chrono::seconds(3);

struct Task {
  std::function<void()> work;
  std::promise<void> done;
};

// Another app may hold the clipboard for a moment.
bool OpenWithRetries(HWND window) {
  for (int attempt = 0; attempt < 20; attempt++) {
    if (OpenClipboard(window)) return true;
    Sleep(10);
  }
  return false;
}

class Opened {
 public:
  explicit Opened(HWND window) : open_(OpenWithRetries(window)) {}
  ~Opened() {
    if (open_) CloseClipboard();
  }
  explicit operator bool() const { return open_; }

 private:
  bool open_;
};

std::vector<uint8_t> GlobalBytes(HANDLE handle) {
  std::vector<uint8_t> bytes;
  if (!handle) return bytes;
  SIZE_T size = GlobalSize(handle);
  const void *data = GlobalLock(handle);
  if (!data) return bytes;
  bytes.assign(static_cast<const uint8_t *>(data), static_cast<const uint8_t *>(data) + size);
  GlobalUnlock(handle);
  return bytes;
}

bool SetBytes(UINT format, const void *data, size_t size) {
  HGLOBAL global = GlobalAlloc(GMEM_MOVEABLE, size);
  if (!global) return false;
  void *target = GlobalLock(global);
  if (!target) {
    GlobalFree(global);
    return false;
  }
  memcpy(target, data, size);
  GlobalUnlock(global);
  if (!SetClipboardData(format, global)) {
    GlobalFree(global);
    return false;
  }
  return true;
}

std::string Utf8(const std::wstring &wide) {
  if (wide.empty()) return {};
  int size = WideCharToMultiByte(CP_UTF8, 0, wide.data(), static_cast<int>(wide.size()), nullptr, 0, nullptr, nullptr);
  std::string out(static_cast<size_t>(size), '\0');
  WideCharToMultiByte(CP_UTF8, 0, wide.data(), static_cast<int>(wide.size()), out.data(), size, nullptr, nullptr);
  return out;
}

std::wstring Wide(const std::string &utf8) {
  if (utf8.empty()) return {};
  int size = MultiByteToWideChar(CP_UTF8, 0, utf8.data(), static_cast<int>(utf8.size()), nullptr, 0);
  std::wstring out(static_cast<size_t>(size), L'\0');
  MultiByteToWideChar(CP_UTF8, 0, utf8.data(), static_cast<int>(utf8.size()), out.data(), size);
  return out;
}

// Windows ends lines with CR LF; the other side with LF.
std::string ToLf(const std::string &text) {
  std::string out;
  out.reserve(text.size());
  for (size_t i = 0; i < text.size(); i++) {
    if (text[i] == '\r' && i + 1 < text.size() && text[i + 1] == '\n') continue;
    out.push_back(text[i]);
  }
  return out;
}

std::string ToCrLf(const std::string &text) {
  std::string out;
  out.reserve(text.size() + text.size() / 16);
  for (size_t i = 0; i < text.size(); i++) {
    if (text[i] == '\n' && (i == 0 || text[i - 1] != '\r')) out.push_back('\r');
    out.push_back(text[i]);
  }
  return out;
}

ComPtr<IWICImagingFactory> Wic() {
  ComPtr<IWICImagingFactory> factory;
  CoCreateInstance(CLSID_WICImagingFactory, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&factory));
  return factory;
}

// A clipboard bitmap (CF_DIB: header, optional masks, rows) as PNG; 24 and 32 bits per pixel.
std::vector<uint8_t> DibToPng(const std::vector<uint8_t> &dib) {
  if (dib.size() < sizeof(BITMAPINFOHEADER)) return {};
  BITMAPINFOHEADER header;
  memcpy(&header, dib.data(), sizeof(header));
  if (header.biWidth <= 0 || header.biHeight == 0 || (header.biBitCount != 32 && header.biBitCount != 24) ||
      (header.biCompression != BI_RGB && header.biCompression != BI_BITFIELDS))
    return {};
  UINT width = static_cast<UINT>(header.biWidth);
  UINT height = static_cast<UINT>(header.biHeight < 0 ? -header.biHeight : header.biHeight);
  size_t offset = header.biSize;
  if (header.biCompression == BI_BITFIELDS && header.biSize == sizeof(BITMAPINFOHEADER)) offset += 12;
  size_t stride = ((static_cast<size_t>(width) * header.biBitCount + 31) / 32) * 4;
  if (dib.size() < offset + stride * height) return {};
  std::vector<uint8_t> bgra(static_cast<size_t>(width) * height * 4);
  bool anyAlpha = false;
  for (UINT y = 0; y < height; y++) {
    UINT sourceRow = header.biHeight > 0 ? height - 1 - y : y;
    const uint8_t *row = dib.data() + offset + stride * sourceRow;
    uint8_t *out = bgra.data() + static_cast<size_t>(y) * width * 4;
    for (UINT x = 0; x < width; x++) {
      const uint8_t *pixel = row + x * (header.biBitCount / 8);
      out[x * 4] = pixel[0];
      out[x * 4 + 1] = pixel[1];
      out[x * 4 + 2] = pixel[2];
      out[x * 4 + 3] = header.biBitCount == 32 ? pixel[3] : 255;
      anyAlpha = anyAlpha || out[x * 4 + 3] != 0;
    }
  }
  // Most apps leave a 32-bit bitmap's alpha at zero: opaque, not invisible.
  if (!anyAlpha)
    for (size_t i = 3; i < bgra.size(); i += 4) bgra[i] = 255;

  auto factory = Wic();
  ComPtr<IWICBitmap> bitmap;
  ComPtr<IStream> stream;
  ComPtr<IWICBitmapEncoder> encoder;
  ComPtr<IWICBitmapFrameEncode> frame;
  if (!factory ||
      FAILED(factory->CreateBitmapFromMemory(width, height, GUID_WICPixelFormat32bppBGRA, width * 4,
                                             static_cast<UINT>(bgra.size()), bgra.data(), &bitmap)) ||
      FAILED(CreateStreamOnHGlobal(nullptr, TRUE, &stream)) ||
      FAILED(factory->CreateEncoder(GUID_ContainerFormatPng, nullptr, &encoder)) ||
      FAILED(encoder->Initialize(stream.Get(), WICBitmapEncoderNoCache)) ||
      FAILED(encoder->CreateNewFrame(&frame, nullptr)) || FAILED(frame->Initialize(nullptr)) ||
      FAILED(frame->WriteSource(bitmap.Get(), nullptr)) || FAILED(frame->Commit()) || FAILED(encoder->Commit()))
    return {};
  HGLOBAL global = nullptr;
  if (FAILED(GetHGlobalFromStream(stream.Get(), &global))) return {};
  STATSTG stat{};
  stream->Stat(&stat, STATFLAG_NONAME);
  std::vector<uint8_t> png = GlobalBytes(global);
  png.resize(static_cast<size_t>(stat.cbSize.QuadPart));
  return png;
}

// A PNG as a bottom-up 32-bit CF_DIB, for apps that paste only bitmaps.
std::vector<uint8_t> PngToDib(const std::vector<uint8_t> &png) {
  auto factory = Wic();
  ComPtr<IWICStream> stream;
  ComPtr<IWICBitmapDecoder> decoder;
  ComPtr<IWICBitmapFrameDecode> frame;
  ComPtr<IWICFormatConverter> converter;
  UINT width = 0, height = 0;
  if (!factory || FAILED(factory->CreateStream(&stream)) ||
      FAILED(stream->InitializeFromMemory(const_cast<BYTE *>(png.data()), static_cast<DWORD>(png.size()))) ||
      FAILED(factory->CreateDecoderFromStream(stream.Get(), nullptr, WICDecodeMetadataCacheOnDemand, &decoder)) ||
      FAILED(decoder->GetFrame(0, &frame)) || FAILED(frame->GetSize(&width, &height)) || !width || !height ||
      FAILED(factory->CreateFormatConverter(&converter)) ||
      FAILED(converter->Initialize(frame.Get(), GUID_WICPixelFormat32bppBGRA, WICBitmapDitherTypeNone, nullptr, 0,
                                   WICBitmapPaletteTypeCustom)))
    return {};
  size_t stride = static_cast<size_t>(width) * 4;
  std::vector<uint8_t> pixels(stride * height);
  if (FAILED(converter->CopyPixels(nullptr, static_cast<UINT>(stride), static_cast<UINT>(pixels.size()), pixels.data())))
    return {};
  BITMAPINFOHEADER header{};
  header.biSize = sizeof(header);
  header.biWidth = static_cast<LONG>(width);
  header.biHeight = static_cast<LONG>(height);
  header.biPlanes = 1;
  header.biBitCount = 32;
  header.biCompression = BI_RGB;
  header.biSizeImage = static_cast<DWORD>(pixels.size());
  std::vector<uint8_t> dib(sizeof(header) + pixels.size());
  memcpy(dib.data(), &header, sizeof(header));
  for (UINT y = 0; y < height; y++)
    memcpy(dib.data() + sizeof(header) + stride * (height - 1 - y), pixels.data() + stride * y, stride);
  return dib;
}

UINT PngFormat() { return RegisterClipboardFormatW(L"PNG"); }

// Formats password managers and other private copies carry so clipboard tools leave them alone.
bool MarkedPrivate() {
  static const UINT exclude = RegisterClipboardFormatW(L"ExcludeClipboardContentFromMonitorProcessing");
  static const UINT ignore = RegisterClipboardFormatW(L"Clipboard Viewer Ignore");
  return IsClipboardFormatAvailable(exclude) || IsClipboardFormatAvailable(ignore);
}

}  // namespace

WindowsClipboard::WindowsClipboard() {
  HANDLE ready = CreateEventW(nullptr, TRUE, FALSE, nullptr);
  thread_ = std::thread([this, ready] { Loop(ready); });
  WaitForSingleObject(ready, 5000);
  CloseHandle(ready);
}

WindowsClipboard::~WindowsClipboard() {
  if (threadId_) PostThreadMessageW(threadId_, WM_QUIT, 0, 0);
  if (thread_.joinable()) thread_.join();
}

void WindowsClipboard::Loop(HANDLE ready) {
  CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED);
  WNDCLASSW type{};
  type.lpfnWndProc = DefWindowProcW;
  type.hInstance = GetModuleHandleW(nullptr);
  type.lpszClassName = L"LobeHubRemoteControlClipboard";
  RegisterClassW(&type);
  window_ = CreateWindowExW(0, type.lpszClassName, L"", 0, 0, 0, 0, 0, HWND_MESSAGE, nullptr, type.hInstance, nullptr);
  MSG message;
  PeekMessageW(&message, nullptr, WM_USER, WM_USER, PM_NOREMOVE);  // the thread's queue, before anyone posts to it
  threadId_ = GetCurrentThreadId();
  SetEvent(ready);
  while (GetMessageW(&message, nullptr, 0, 0) > 0) {
    if (message.hwnd == nullptr && message.message == kRunTask) {
      std::unique_ptr<std::shared_ptr<Task>> task(reinterpret_cast<std::shared_ptr<Task> *>(message.lParam));
      (*task)->work();
      (*task)->done.set_value();
      continue;
    }
    DispatchMessageW(&message);
  }
  if (window_) DestroyWindow(window_);
  CoUninitialize();
}

bool WindowsClipboard::Run(std::function<void()> work) {
  if (!threadId_ || !window_) return false;
  auto task = std::make_shared<Task>();
  task->work = std::move(work);
  auto done = task->done.get_future();
  auto *posted = new std::shared_ptr<Task>(task);
  if (!PostThreadMessageW(threadId_, kRunTask, 0, reinterpret_cast<LPARAM>(posted))) {
    delete posted;
    return false;
  }
  return done.wait_for(kTimeout) == std::future_status::ready;
}

uint64_t WindowsClipboard::ChangeCount() { return GetClipboardSequenceNumber(); }

std::optional<ClipboardContent> WindowsClipboard::Read() {
  std::lock_guard<std::mutex> lock(mutex_);
  auto result = std::make_shared<std::optional<ClipboardContent>>();
  HWND window = window_;
  bool finished = Run([result, window] {
    Opened opened(window);
    if (!opened || MarkedPrivate()) return;
    if (IsClipboardFormatAvailable(CF_UNICODETEXT)) {
      std::vector<uint8_t> bytes = GlobalBytes(GetClipboardData(CF_UNICODETEXT));
      std::wstring wide(reinterpret_cast<const wchar_t *>(bytes.data()), bytes.size() / sizeof(wchar_t));
      wide.resize(wcsnlen(wide.c_str(), wide.size()));
      std::string text = ToLf(Utf8(wide));
      *result = ClipboardContent{"text/plain", std::vector<uint8_t>(text.begin(), text.end())};
      return;
    }
    UINT png = PngFormat();
    if (png && IsClipboardFormatAvailable(png)) {
      std::vector<uint8_t> bytes = GlobalBytes(GetClipboardData(png));
      if (!bytes.empty()) {
        *result = ClipboardContent{"image/png", std::move(bytes)};
        return;
      }
    }
    if (IsClipboardFormatAvailable(CF_DIB)) {
      std::vector<uint8_t> converted = DibToPng(GlobalBytes(GetClipboardData(CF_DIB)));
      if (!converted.empty()) *result = ClipboardContent{"image/png", std::move(converted)};
    }
  });
  return finished ? *result : std::nullopt;
}

bool WindowsClipboard::Write(const ClipboardContent &content, std::string &error) {
  std::lock_guard<std::mutex> lock(mutex_);
  auto failure = std::make_shared<std::string>();
  HWND window = window_;
  // A copy: the work may still run after a timeout has returned to the caller.
  bool finished = Run([failure, window, content] {
    // Converted before the clipboard is opened, so it is held as briefly as possible.
    std::wstring text;
    std::vector<uint8_t> dib;
    if (content.mime == "text/plain") {
      text = Wide(ToCrLf(std::string(content.bytes.begin(), content.bytes.end())));
    } else {
      dib = PngToDib(content.bytes);
      if (dib.empty()) {
        *failure = "The picture could not be read.";
        return;
      }
    }
    Opened opened(window);
    if (!opened || !EmptyClipboard()) {
      *failure = "Another app is using the clipboard of the streamed PC.";
      return;
    }
    bool written = content.mime == "text/plain"
                       ? SetBytes(CF_UNICODETEXT, text.c_str(), (text.size() + 1) * sizeof(wchar_t))
                       : SetBytes(CF_DIB, dib.data(), dib.size()) && SetBytes(PngFormat(), content.bytes.data(), content.bytes.size());
    if (!written) *failure = "The clipboard did not take these contents.";
  });
  if (!finished) {
    error = "The clipboard of the streamed PC did not answer.";
    return false;
  }
  if (!failure->empty()) {
    error = *failure;
    return false;
  }
  return true;
}

}  // namespace lobe
