#include <gtest/gtest.h>

#include <chrono>
#include <condition_variable>
#include <cstdlib>
#include <mutex>
#include <vector>

#include "media/WindowsDesktop.h"

using namespace std::chrono_literals;

// The real display: only in an interactive session (a scheduled task with /IT), so this runs when
// LOBEHUB_TEST_DESKTOP is set and is skipped over ssh and in CI.
TEST(DesktopVideo, CapturesAndEncodesTheDisplay) {
  char *flag = nullptr;
  size_t size = 0;
  bool enabled = _dupenv_s(&flag, &size, "LOBEHUB_TEST_DESKTOP") == 0 && flag;
  free(flag);
  if (!enabled) GTEST_SKIP() << "needs the interactive desktop (LOBEHUB_TEST_DESKTOP)";

  lobe::media::WindowsDesktop desktop;
  auto display = desktop.MainDisplay();
  ASSERT_GT(display.pixelWidth, 0);
  ASSERT_GT(display.pixelHeight, 0);

  std::mutex mutex;
  std::condition_variable changed;
  std::vector<lobe::stream::EncodedFrame> frames;
  std::string error;
  auto capture = desktop.OpenDisplay({1280, 720, 60, 8'000'000},
                                     [&](lobe::stream::EncodedFrame &&frame) {
                                       std::lock_guard<std::mutex> lock(mutex);
                                       frames.push_back(std::move(frame));
                                       changed.notify_all();
                                     },
                                     [](std::string) {}, error);
  ASSERT_NE(capture, nullptr) << error;
  {
    std::unique_lock<std::mutex> lock(mutex);
    ASSERT_TRUE(changed.wait_for(lock, 5s, [&] { return !frames.empty(); }));
    EXPECT_TRUE(frames[0].unit.key);
    EXPECT_EQ(frames[0].unit.paramSets.size(), 2u);
    EXPECT_EQ(frames[0].width, 1280);
    EXPECT_EQ(frames[0].height, 720);
  }
  // A still desktop sends nothing new; a keyframe request re-encodes the last picture.
  size_t before = 0;
  {
    std::lock_guard<std::mutex> lock(mutex);
    before = frames.size();
  }
  capture->RequestKeyframe();
  {
    std::unique_lock<std::mutex> lock(mutex);
    ASSERT_TRUE(changed.wait_for(lock, 3s, [&] {
      for (size_t i = before; i < frames.size(); i++)
        if (frames[i].unit.key) return true;
      return false;
    }));
  }
  capture->Close();
}
