#include "ui/PresencePill.h"

#include <d2d1.h>
#include <dwrite.h>
#include <shellscalingapi.h>
#include <wrl/client.h>

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <condition_variable>
#include <mutex>
#include <thread>

namespace lobe::ui {

using Microsoft::WRL::ComPtr;

namespace {

std::wstring Wide(const std::string &text) {
  if (text.empty()) return {};
  int size = MultiByteToWideChar(CP_UTF8, 0, text.data(), static_cast<int>(text.size()), nullptr, 0);
  std::wstring out(size, L'\0');
  MultiByteToWideChar(CP_UTF8, 0, text.data(), static_cast<int>(text.size()), out.data(), size);
  return out;
}

bool IsChinese(const std::string &locale) { return locale.rfind("zh", 0) == 0; }

double EpochMs() {
  return static_cast<double>(
      std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::system_clock::now().time_since_epoch()).count());
}

constexpr UINT kUpdate = WM_APP + 1;
constexpr UINT_PTR kTick = 1;
constexpr wchar_t kPillClass[] = L"LobeHubRemoteControlPill";
constexpr wchar_t kFrameClass[] = L"LobeHubRemoteControlFrame";

D2D1_COLOR_F Rgba(uint32_t rgb, float alpha = 1.0f) {
  return D2D1::ColorF(((rgb >> 16) & 255) / 255.0f, ((rgb >> 8) & 255) / 255.0f, (rgb & 255) / 255.0f, alpha);
}

// The look from the board (artboard/win-remote-control, presence · A), at 96 DPI.
constexpr float kFontSize = 13;
constexpr float kPadLeft = 14, kPadRight = 6, kPadY = 6, kGap = 10;
constexpr float kButtonHeight = 28, kButtonPad = 12;
constexpr float kDot = 8, kDotRing = 3;
constexpr float kTop = 14, kShadow = 12;
constexpr uint32_t kWarning = 0xFFB224;
constexpr int kFrameWidth = 3;

}  // namespace

PillText TextFor(const std::string &locale, const std::vector<helper::PublishingSession> &sessions) {
  PillText text;
  bool zh = IsChinese(locale);
  text.button = zh ? L"断开" : L"Disconnect";
  if (sessions.empty()) return text;
  text.name = Wide(sessions.front().viewerName);
  size_t others = sessions.size() - 1;
  // Guests who may only watch: nobody controls this PC.
  if (std::all_of(sessions.begin(), sessions.end(), [](const auto &session) { return session.guest == "view"; })) {
    if (zh) {
      text.message = others ? L" 等 " + std::to_wstring(sessions.size()) + L" 人正在看这台电脑的屏幕" : L" 正在看这台电脑的屏幕";
    } else {
      text.message = others ? L" and " + std::to_wstring(others) + (others == 1 ? L" other are" : L" others are") + L" watching this PC"
                            : L" is watching this PC";
    }
    return text;
  }
  if (zh) {
    text.message = others ? L" 等 " + std::to_wstring(sessions.size()) + L" 台设备正在远程控制这台电脑" : L" 正在远程控制这台电脑";
  } else {
    text.message = others ? L" and " + std::to_wstring(others) + (others == 1 ? L" other device are" : L" other devices are") +
                                L" controlling this PC"
                          : L" is controlling this PC";
  }
  return text;
}

std::wstring FormatElapsed(int64_t seconds) {
  seconds = std::max<int64_t>(0, seconds);
  wchar_t out[32];
  if (seconds >= 3600) {
    swprintf(out, 32, L"%lld:%02lld:%02lld", seconds / 3600, (seconds / 60) % 60, seconds % 60);
  } else {
    swprintf(out, 32, L"%02lld:%02lld", seconds / 60, seconds % 60);
  }
  return out;
}

std::string SystemLocale() {
  wchar_t name[LOCALE_NAME_MAX_LENGTH] = {};
  if (!LCIDToLocaleName(MAKELCID(GetSystemDefaultUILanguage(), SORT_DEFAULT), name, LOCALE_NAME_MAX_LENGTH, 0)) return "en-US";
  std::string out;
  for (wchar_t *c = name; *c; c++) out += static_cast<char>(*c);
  return out;
}

struct PresencePill::Ui {
  std::function<void()> onDisconnect;
  bool capturable = false;
  std::thread thread;
  DWORD threadId = 0;
  std::mutex mutex;
  std::condition_variable ready;
  bool started = false;

  // Under mutex: what to show.
  std::string locale = SystemLocale();
  std::vector<helper::PublishingSession> sessions;

  // UI thread only.
  std::atomic<HWND> pill{nullptr};
  std::atomic<HWND> frame{nullptr};
  ComPtr<ID2D1Factory> d2d;
  ComPtr<IDWriteFactory> dwrite;
  ComPtr<ID2D1DCRenderTarget> target;
  float scale = 1;
  SIZE size{};
  D2D1_RECT_F button{};
  bool hover = false;
  bool pressed = false;
  std::atomic<LONG> buttonX{0}, buttonY{0};

  void Run() {
    threadId = GetCurrentThreadId();
    D2D1CreateFactory(D2D1_FACTORY_TYPE_SINGLE_THREADED, d2d.GetAddressOf());
    DWriteCreateFactory(DWRITE_FACTORY_TYPE_SHARED, __uuidof(IDWriteFactory), reinterpret_cast<IUnknown **>(dwrite.GetAddressOf()));
    D2D1_RENDER_TARGET_PROPERTIES properties = D2D1::RenderTargetProperties(
        D2D1_RENDER_TARGET_TYPE_DEFAULT, D2D1::PixelFormat(DXGI_FORMAT_B8G8R8A8_UNORM, D2D1_ALPHA_MODE_PREMULTIPLIED));
    if (d2d) d2d->CreateDCRenderTarget(&properties, target.GetAddressOf());

    HINSTANCE instance = GetModuleHandleW(nullptr);
    WNDCLASSEXW pillClass{sizeof(pillClass)};
    pillClass.lpfnWndProc = PillProc;
    pillClass.hInstance = instance;
    pillClass.lpszClassName = kPillClass;
    pillClass.hCursor = LoadCursorW(nullptr, IDC_ARROW);
    RegisterClassExW(&pillClass);
    WNDCLASSEXW frameClass{sizeof(frameClass)};
    frameClass.lpfnWndProc = FrameProc;
    frameClass.hInstance = instance;
    frameClass.lpszClassName = kFrameClass;
    frameClass.hbrBackground = CreateSolidBrush(RGB(0xFF, 0xB2, 0x24));
    RegisterClassExW(&frameClass);

    DWORD style = WS_EX_LAYERED | WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE;
    HWND pillWindow = CreateWindowExW(style, kPillClass, L"LobeHub Remote Control", WS_POPUP, 0, 0, 1, 1, nullptr, nullptr, instance, this);
    HWND frameWindow =
        CreateWindowExW(style | WS_EX_TRANSPARENT, kFrameClass, L"", WS_POPUP, 0, 0, 1, 1, nullptr, nullptr, instance, this);
    // Not in the picture: the viewer sees the PC's screen, not these.
    if (!capturable) {
      SetWindowDisplayAffinity(pillWindow, WDA_EXCLUDEFROMCAPTURE);
      SetWindowDisplayAffinity(frameWindow, WDA_EXCLUDEFROMCAPTURE);
    }
    SetLayeredWindowAttributes(frameWindow, 0, 255, LWA_ALPHA);
    pill = pillWindow;
    frame = frameWindow;
    {
      std::lock_guard<std::mutex> lock(mutex);
      started = true;
    }
    ready.notify_all();

    MSG message;
    while (GetMessageW(&message, nullptr, 0, 0) > 0) {
      TranslateMessage(&message);
      DispatchMessageW(&message);
    }
    DestroyWindow(pillWindow);
    DestroyWindow(frameWindow);
    pill = nullptr;
    frame = nullptr;
  }

  static Ui *From(HWND window, UINT message, LPARAM lparam) {
    if (message == WM_NCCREATE) {
      auto *ui = static_cast<Ui *>(reinterpret_cast<CREATESTRUCTW *>(lparam)->lpCreateParams);
      SetWindowLongPtrW(window, GWLP_USERDATA, reinterpret_cast<LONG_PTR>(ui));
      return ui;
    }
    return reinterpret_cast<Ui *>(GetWindowLongPtrW(window, GWLP_USERDATA));
  }

  static LRESULT CALLBACK FrameProc(HWND window, UINT message, WPARAM wparam, LPARAM lparam) {
    From(window, message, lparam);
    if (message == WM_NCHITTEST) return HTTRANSPARENT;
    if (message == WM_MOUSEACTIVATE) return MA_NOACTIVATE;
    return DefWindowProcW(window, message, wparam, lparam);
  }

  static LRESULT CALLBACK PillProc(HWND window, UINT message, WPARAM wparam, LPARAM lparam) {
    Ui *ui = From(window, message, lparam);
    if (!ui) return DefWindowProcW(window, message, wparam, lparam);
    switch (message) {
      case WM_MOUSEACTIVATE:
        return MA_NOACTIVATE;
      case kUpdate:
      case WM_DISPLAYCHANGE:
      case WM_DPICHANGED:
        ui->Show();
        return 0;
      case WM_TIMER:
        ui->Show();
        return 0;
      case WM_MOUSEMOVE: {
        bool over = ui->OverButton(lparam);
        if (over != ui->hover) {
          ui->hover = over;
          TRACKMOUSEEVENT track{sizeof(track), TME_LEAVE, window, 0};
          TrackMouseEvent(&track);
          ui->Draw();
        }
        return 0;
      }
      case WM_MOUSELEAVE:
        ui->hover = false;
        ui->pressed = false;
        ui->Draw();
        return 0;
      case WM_SETCURSOR:
        if (ui->hover) {
          SetCursor(LoadCursorW(nullptr, IDC_HAND));
          return TRUE;
        }
        break;
      case WM_LBUTTONDOWN:
        ui->pressed = ui->OverButton(lparam);
        if (ui->pressed) ui->Draw();
        return 0;
      case WM_LBUTTONUP:
        if (ui->pressed && ui->OverButton(lparam)) {
          ui->pressed = false;
          ui->Draw();
          if (ui->onDisconnect) ui->onDisconnect();
        }
        ui->pressed = false;
        return 0;
    }
    return DefWindowProcW(window, message, wparam, lparam);
  }

  bool OverButton(LPARAM lparam) const {
    float x = static_cast<float>(static_cast<short>(LOWORD(lparam)));
    float y = static_cast<float>(static_cast<short>(HIWORD(lparam)));
    return x >= button.left && x <= button.right && y >= button.top && y <= button.bottom;
  }

  void Snapshot(std::string &outLocale, std::vector<helper::PublishingSession> &outSessions) {
    std::lock_guard<std::mutex> lock(mutex);
    outLocale = locale;
    outSessions = sessions;
  }

  // Places both windows for what is to show now, or hides them.
  void Show() {
    std::string currentLocale;
    std::vector<helper::PublishingSession> current;
    Snapshot(currentLocale, current);
    HWND pillWindow = pill, frameWindow = frame;
    if (current.empty()) {
      KillTimer(pillWindow, kTick);
      ShowWindow(pillWindow, SW_HIDE);
      ShowWindow(frameWindow, SW_HIDE);
      return;
    }
    SetTimer(pillWindow, kTick, 1000, nullptr);
    HMONITOR monitor = MonitorFromPoint(POINT{0, 0}, MONITOR_DEFAULTTOPRIMARY);
    MONITORINFO info{sizeof(info)};
    GetMonitorInfoW(monitor, &info);
    UINT dpiX = 96, dpiY = 96;
    GetDpiForMonitor(monitor, MDT_EFFECTIVE_DPI, &dpiX, &dpiY);
    scale = dpiX / 96.0f;

    // The frame: a window the size of the display with its middle cut out.
    const RECT &screen = info.rcMonitor;
    int width = screen.right - screen.left, height = screen.bottom - screen.top;
    int border = std::max(1, static_cast<int>(std::lround(kFrameWidth * scale)));
    HRGN outer = CreateRectRgn(0, 0, width, height);
    HRGN inner = CreateRectRgn(border, border, width - border, height - border);
    CombineRgn(outer, outer, inner, RGN_DIFF);
    DeleteObject(inner);
    SetWindowRgn(frameWindow, outer, FALSE);
    SetWindowPos(frameWindow, HWND_TOPMOST, screen.left, screen.top, width, height, SWP_NOACTIVATE | SWP_SHOWWINDOW);

    Draw(currentLocale, current, screen);
  }

  void Draw() {
    std::string currentLocale;
    std::vector<helper::PublishingSession> current;
    Snapshot(currentLocale, current);
    if (current.empty()) return;
    HMONITOR monitor = MonitorFromPoint(POINT{0, 0}, MONITOR_DEFAULTTOPRIMARY);
    MONITORINFO info{sizeof(info)};
    GetMonitorInfoW(monitor, &info);
    Draw(currentLocale, current, info.rcMonitor);
  }

  ComPtr<IDWriteTextLayout> Layout(const std::wstring &text, const wchar_t *family, DWRITE_FONT_WEIGHT weight, float fontSize) {
    ComPtr<IDWriteTextFormat> format;
    ComPtr<IDWriteTextLayout> layout;
    if (FAILED(dwrite->CreateTextFormat(family, nullptr, weight, DWRITE_FONT_STYLE_NORMAL, DWRITE_FONT_STRETCH_NORMAL, fontSize,
                                        L"", format.GetAddressOf())))
      return nullptr;
    format->SetWordWrapping(DWRITE_WORD_WRAPPING_NO_WRAP);
    dwrite->CreateTextLayout(text.c_str(), static_cast<UINT32>(text.size()), format.Get(), 10000, 1000, layout.GetAddressOf());
    return layout;
  }

  static float WidthOf(IDWriteTextLayout *layout) {
    DWRITE_TEXT_METRICS metrics{};
    if (layout) layout->GetMetrics(&metrics);
    return metrics.widthIncludingTrailingWhitespace;
  }

  void Draw(const std::string &currentLocale, const std::vector<helper::PublishingSession> &current, const RECT &screen) {
    if (!target || !dwrite) return;
    PillText text = TextFor(currentLocale, current);
    double earliest = current.front().startedAt;
    for (const auto &session : current) earliest = std::min(earliest, session.startedAt);
    std::wstring elapsed = FormatElapsed(static_cast<int64_t>((EpochMs() - earliest) / 1000));

    const float s = scale;
    const wchar_t *family = IsChinese(currentLocale) ? L"Microsoft YaHei UI" : L"Segoe UI";
    auto message = Layout(text.name + text.message, family, DWRITE_FONT_WEIGHT_NORMAL, kFontSize * s);
    if (message) message->SetFontWeight(DWRITE_FONT_WEIGHT_SEMI_BOLD, DWRITE_TEXT_RANGE{0, static_cast<UINT32>(text.name.size())});
    auto time = Layout(elapsed, L"Consolas", DWRITE_FONT_WEIGHT_NORMAL, kFontSize * s);
    auto label = Layout(text.button, family, DWRITE_FONT_WEIGHT_MEDIUM, kFontSize * s);
    float messageWidth = WidthOf(message.Get()), timeWidth = WidthOf(time.Get()), labelWidth = WidthOf(label.Get());

    float buttonWidth = labelWidth + kButtonPad * 2 * s;
    float pillHeight = (kButtonHeight + kPadY * 2) * s;
    float pillWidth = kPadLeft * s + kDot * s + kGap * s + messageWidth + kGap * s + timeWidth + kGap * s + buttonWidth + kPadRight * s;
    float margin = kShadow * s;
    size.cx = static_cast<LONG>(std::ceil(pillWidth + margin * 2));
    size.cy = static_cast<LONG>(std::ceil(pillHeight + margin * 2));

    HDC screenDc = GetDC(nullptr);
    HDC dc = CreateCompatibleDC(screenDc);
    BITMAPINFO bitmapInfo{};
    bitmapInfo.bmiHeader = {sizeof(BITMAPINFOHEADER), size.cx, -size.cy, 1, 32, BI_RGB};
    void *bits = nullptr;
    HBITMAP bitmap = CreateDIBSection(dc, &bitmapInfo, DIB_RGB_COLORS, &bits, nullptr, 0);
    HGDIOBJ old = SelectObject(dc, bitmap);
    RECT bounds{0, 0, size.cx, size.cy};
    target->BindDC(dc, &bounds);
    target->BeginDraw();
    target->Clear(D2D1::ColorF(0, 0, 0, 0));
    target->SetTextAntialiasMode(D2D1_TEXT_ANTIALIAS_MODE_GRAYSCALE);

    ComPtr<ID2D1SolidColorBrush> brush;
    target->CreateSolidColorBrush(Rgba(0), brush.GetAddressOf());
    D2D1_RECT_F body{margin, margin, margin + pillWidth, margin + pillHeight};
    float radius = pillHeight / 2;
    // A soft shadow: rings of falling opacity.
    for (int i = 6; i >= 1; i--) {
      float spread = i * 1.6f * s;
      brush->SetColor(Rgba(0, 0.035f));
      target->FillRoundedRectangle(
          D2D1::RoundedRect(D2D1::RectF(body.left - spread, body.top - spread + 2 * s, body.right + spread, body.bottom + spread + 2 * s),
                            radius + spread, radius + spread),
          brush.Get());
    }
    brush->SetColor(Rgba(0x1A1A1A, 0.94f));
    target->FillRoundedRectangle(D2D1::RoundedRect(body, radius, radius), brush.Get());
    brush->SetColor(Rgba(0xFFFFFF, 0.10f));
    target->DrawRoundedRectangle(D2D1::RoundedRect(D2D1::RectF(body.left + 0.5f, body.top + 0.5f, body.right - 0.5f, body.bottom - 0.5f),
                                                   radius, radius),
                                 brush.Get(), 1.0f);

    float x = body.left + kPadLeft * s;
    float middle = (body.top + body.bottom) / 2;
    brush->SetColor(Rgba(kWarning, 0.25f));
    target->FillEllipse(D2D1::Ellipse(D2D1::Point2F(x + kDot * s / 2, middle), (kDot / 2 + kDotRing) * s, (kDot / 2 + kDotRing) * s),
                        brush.Get());
    brush->SetColor(Rgba(kWarning));
    target->FillEllipse(D2D1::Ellipse(D2D1::Point2F(x + kDot * s / 2, middle), kDot * s / 2, kDot * s / 2), brush.Get());
    x += kDot * s + kGap * s;

    auto drawText = [&](IDWriteTextLayout *layout, float left, uint32_t color) {
      if (!layout) return;
      DWRITE_TEXT_METRICS metrics{};
      layout->GetMetrics(&metrics);
      brush->SetColor(Rgba(color));
      target->DrawTextLayout(D2D1::Point2F(left, middle - metrics.height / 2), layout, brush.Get());
    };
    drawText(message.Get(), x, 0xFFFFFF);
    x += messageWidth + kGap * s;
    drawText(time.Get(), x, 0xAAAAAA);
    x += timeWidth + kGap * s;

    button = D2D1::RectF(x, middle - kButtonHeight * s / 2, x + buttonWidth, middle + kButtonHeight * s / 2);
    buttonX = static_cast<LONG>((button.left + button.right) / 2);
    buttonY = static_cast<LONG>((button.top + button.bottom) / 2);
    brush->SetColor(Rgba(pressed ? 0xBBBBBB : hover ? 0xFFFFFF : 0xEEEEEE));
    target->FillRoundedRectangle(D2D1::RoundedRect(button, kButtonHeight * s / 2, kButtonHeight * s / 2), brush.Get());
    drawText(label.Get(), button.left + kButtonPad * s, 0x000000);
    target->EndDraw();

    POINT position{screen.left + (screen.right - screen.left - size.cx) / 2,
                   screen.top + static_cast<LONG>(kTop * s - margin)};
    POINT origin{0, 0};
    BLENDFUNCTION blend{AC_SRC_OVER, 0, 255, AC_SRC_ALPHA};
    HWND pillWindow = pill;
    UpdateLayeredWindow(pillWindow, screenDc, &position, &size, dc, &origin, 0, &blend, ULW_ALPHA);
    // Back on top of whatever became topmost since (a full-screen app, another topmost window).
    SetWindowPos(pillWindow, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW);

    SelectObject(dc, old);
    DeleteObject(bitmap);
    DeleteDC(dc);
    ReleaseDC(nullptr, screenDc);
  }
};

PresencePill::PresencePill(std::function<void()> onDisconnect, bool capturable) : ui_(std::make_unique<Ui>()) {
  ui_->onDisconnect = std::move(onDisconnect);
  ui_->capturable = capturable;
  ui_->thread = std::thread([ui = ui_.get()] { ui->Run(); });
  std::unique_lock<std::mutex> lock(ui_->mutex);
  ui_->ready.wait(lock, [&] { return ui_->started; });
}

PresencePill::~PresencePill() {
  PostThreadMessageW(ui_->threadId, WM_QUIT, 0, 0);
  if (ui_->thread.joinable()) ui_->thread.join();
}

void PresencePill::SetLocale(const std::string &locale) {
  {
    std::lock_guard<std::mutex> lock(ui_->mutex);
    ui_->locale = locale;
  }
  PostMessageW(ui_->pill, kUpdate, 0, 0);
}

void PresencePill::Update(const std::vector<helper::PublishingSession> &sessions) {
  {
    std::lock_guard<std::mutex> lock(ui_->mutex);
    ui_->sessions = sessions;
  }
  PostMessageW(ui_->pill, kUpdate, 0, 0);
}

HWND PresencePill::pill() const { return ui_->pill; }
HWND PresencePill::frame() const { return ui_->frame; }
POINT PresencePill::ButtonCentre() const { return POINT{ui_->buttonX, ui_->buttonY}; }

}  // namespace lobe::ui
