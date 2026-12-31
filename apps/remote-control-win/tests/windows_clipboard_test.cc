// The PC's clipboard itself. Runs against the clipboard of the session the tests run in (over ssh,
// session 0: not the person's desktop).
#include <gtest/gtest.h>
#include <windows.h>

#include <chrono>
#include <cstring>
#include <vector>

#include "media/WindowsClipboard.h"

using lobe::WindowsClipboard;

namespace {

// A 4K screenshot as Snipping Tool leaves it: a bottom-up 32-bit CF_DIB, alpha zero, desktop-like
// content (flat areas, gradients, some detail).
void PutScreenshot(UINT width, UINT height) {
  BITMAPINFOHEADER header{};
  header.biSize = sizeof(header);
  header.biWidth = static_cast<LONG>(width);
  header.biHeight = static_cast<LONG>(height);
  header.biPlanes = 1;
  header.biBitCount = 32;
  header.biCompression = BI_RGB;
  size_t size = sizeof(header) + static_cast<size_t>(width) * height * 4;
  HGLOBAL global = GlobalAlloc(GMEM_MOVEABLE, size);
  ASSERT_NE(global, nullptr);
  auto *bytes = static_cast<uint8_t *>(GlobalLock(global));
  memcpy(bytes, &header, sizeof(header));
  uint8_t *pixels = bytes + sizeof(header);
  uint32_t noise = 12345;
  for (UINT y = 0; y < height; y++) {
    for (UINT x = 0; x < width; x++) {
      uint8_t *p = pixels + (static_cast<size_t>(y) * width + x) * 4;
      noise = noise * 1103515245 + 12345;
      bool detail = (x / 64 + y / 48) % 5 == 0;
      p[0] = static_cast<uint8_t>(detail ? noise >> 24 : x * 255 / width);
      p[1] = static_cast<uint8_t>(detail ? noise >> 16 : y * 255 / height);
      p[2] = static_cast<uint8_t>(detail ? noise >> 8 : 128);
      p[3] = 0;
    }
  }
  GlobalUnlock(global);
  ASSERT_TRUE(OpenClipboard(nullptr));
  EmptyClipboard();
  ASSERT_NE(SetClipboardData(CF_DIB, global), nullptr);
  CloseClipboard();
}

}  // namespace

TEST(WindowsClipboard, ReadsAFourKScreenshotAsPng) {
  PutScreenshot(3840, 2160);
  WindowsClipboard clipboard;
  auto started = std::chrono::steady_clock::now();
  auto content = clipboard.Read();
  auto took = std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now() - started).count();
  ASSERT_TRUE(content.has_value()) << "nothing read after " << took << " ms";
  EXPECT_EQ(content->mime, "image/png");
  ASSERT_GT(content->bytes.size(), 8u);
  EXPECT_EQ(memcmp(content->bytes.data(), "\x89PNG", 4), 0);
}

TEST(WindowsClipboard, PutsAPictureFromTheOtherSideOnAsPngAndBitmap) {
  PutScreenshot(320, 200);
  WindowsClipboard clipboard;
  auto png = clipboard.Read();
  ASSERT_TRUE(png.has_value());
  ASSERT_TRUE(OpenClipboard(nullptr));
  EmptyClipboard();
  CloseClipboard();
  std::string error;
  ASSERT_TRUE(clipboard.Write(*png, error)) << error;
  ASSERT_TRUE(OpenClipboard(nullptr));
  EXPECT_TRUE(IsClipboardFormatAvailable(CF_DIB));
  EXPECT_TRUE(IsClipboardFormatAvailable(RegisterClipboardFormatW(L"PNG")));
  auto *header = static_cast<BITMAPINFOHEADER *>(GlobalLock(GetClipboardData(CF_DIB)));
  ASSERT_NE(header, nullptr);
  EXPECT_EQ(header->biWidth, 320);
  EXPECT_EQ(header->biHeight < 0 ? -header->biHeight : header->biHeight, 200);
  GlobalUnlock(GetClipboardData(CF_DIB));
  CloseClipboard();
}
