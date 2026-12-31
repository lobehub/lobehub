#include <gtest/gtest.h>

#include <windows.h>

#include <cstdlib>

#include "media/WindowsCursor.h"

// The real pointer: only in an interactive session (LOBEHUB_TEST_DESKTOP), like DesktopVideo.
TEST(WindowsCursor, ReadsThePointerAsAPng) {
  char *flag = nullptr;
  size_t size = 0;
  bool enabled = _dupenv_s(&flag, &size, "LOBEHUB_TEST_DESKTOP") == 0 && flag;
  free(flag);
  if (!enabled) GTEST_SKIP() << "needs the interactive desktop (LOBEHUB_TEST_DESKTOP)";
  SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
  SetCursor(LoadCursor(nullptr, IDC_ARROW));
  auto first = lobe::media::ReadCursor();
  ASSERT_TRUE(first);
  EXPECT_EQ(first->pngBase64.rfind("iVBORw0KGgo", 0), 0u) << first->pngBase64.substr(0, 16);
  EXPECT_GT(first->width, 8);
  EXPECT_LE(first->width, 512);
  EXPECT_EQ(first->id.size(), 16u);
  auto again = lobe::media::ReadCursor();
  ASSERT_TRUE(again);
  EXPECT_EQ(again->id, first->id);
  std::printf("cursor %s %.1fx%.1f hot %.1f,%.1f png %zu chars\n", first->id.c_str(), first->width, first->height, first->hotX,
              first->hotY, first->pngBase64.size());
}
