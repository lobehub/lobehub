#include <gtest/gtest.h>

#include <atomic>
#include <chrono>
#include <thread>

#include "ui/PresencePill.h"

using namespace lobe;

namespace {

helper::PublishingSession Session(const std::string &name, double startedAt) {
  helper::PublishingSession session;
  session.id = name;
  session.viewerName = name;
  session.startedAt = startedAt;
  return session;
}

double Now() {
  return static_cast<double>(
      std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::system_clock::now().time_since_epoch()).count());
}

template <typename Check>
bool Eventually(Check check) {
  for (int i = 0; i < 100; i++) {
    if (check()) return true;
    std::this_thread::sleep_for(std::chrono::milliseconds(20));
  }
  return check();
}

}  // namespace

TEST(PresencePill, SaysWhoIsControllingInTheAppsLanguage) {
  auto zh = ui::TextFor("zh-CN", {Session("InneisMac-Studio", 0)});
  EXPECT_EQ(zh.name, L"InneisMac-Studio");
  EXPECT_EQ(zh.message, L" 正在远程控制这台电脑");
  EXPECT_EQ(zh.button, L"断开");
  auto en = ui::TextFor("en-US", {Session("Mac", 0)});
  EXPECT_EQ(en.message, L" is controlling this PC");
  EXPECT_EQ(en.button, L"Disconnect");
}

TEST(PresencePill, CountsTheOthersWhenSeveralWatch) {
  EXPECT_EQ(ui::TextFor("zh-CN", {Session("A", 0), Session("B", 0)}).message, L" 等 2 台设备正在远程控制这台电脑");
  EXPECT_EQ(ui::TextFor("en-US", {Session("A", 0), Session("B", 0)}).message, L" and 1 other device are controlling this PC");
  EXPECT_EQ(ui::TextFor("en-US", {Session("A", 0), Session("B", 0), Session("C", 0)}).message,
            L" and 2 other devices are controlling this PC");
}

TEST(PresencePill, SaysAGuestWhoMayOnlyWatchIsWatching) {
  auto mia = Session("Mia", 0), lin = Session("Lin", 0);
  mia.guest = lin.guest = "view";
  EXPECT_EQ(ui::TextFor("zh-CN", {mia}).message, L" 正在看这台电脑的屏幕");
  EXPECT_EQ(ui::TextFor("en-US", {mia}).message, L" is watching this PC");
  EXPECT_EQ(ui::TextFor("en-US", {mia, lin}).message, L" and 1 other are watching this PC");
  // One who may control counts as controlling, whoever else only watches.
  lin.guest = "control";
  EXPECT_EQ(ui::TextFor("en-US", {lin}).message, L" is controlling this PC");
  EXPECT_EQ(ui::TextFor("zh-CN", {mia, lin}).message, L" 等 2 台设备正在远程控制这台电脑");
}

TEST(PresencePill, FormatsHowLongItHasRun) {
  EXPECT_EQ(ui::FormatElapsed(0), L"00:00");
  EXPECT_EQ(ui::FormatElapsed(754), L"12:34");
  EXPECT_EQ(ui::FormatElapsed(3723), L"1:02:03");
  EXPECT_EQ(ui::FormatElapsed(-5), L"00:00");
}

TEST(PresencePill, ShowsOutOfThePictureWithoutTakingTheFocusAndDisconnects) {
  // Layered windows need the interactive desktop; ssh sessions have none.
  if (!getenv("LOBEHUB_TEST_DESKTOP")) GTEST_SKIP() << "set LOBEHUB_TEST_DESKTOP in an interactive session";
  std::atomic<int> disconnects{0};
  ui::PresencePill pill([&] { disconnects++; });
  ASSERT_TRUE(pill.pill());
  EXPECT_FALSE(IsWindowVisible(pill.pill()));

  pill.Update({Session("InneisMac-Studio", Now() - 754000)});
  ASSERT_TRUE(Eventually([&] { return IsWindowVisible(pill.pill()) && IsWindowVisible(pill.frame()); }));
  for (HWND window : {pill.pill(), pill.frame()}) {
    DWORD affinity = 0;
    ASSERT_TRUE(GetWindowDisplayAffinity(window, &affinity));
    EXPECT_EQ(affinity, static_cast<DWORD>(WDA_EXCLUDEFROMCAPTURE));
    LONG_PTR style = GetWindowLongPtrW(window, GWL_EXSTYLE);
    EXPECT_TRUE(style & WS_EX_NOACTIVATE);
    EXPECT_TRUE(style & WS_EX_TOPMOST);
    EXPECT_TRUE(style & WS_EX_TOOLWINDOW);
  }
  EXPECT_TRUE(GetWindowLongPtrW(pill.frame(), GWL_EXSTYLE) & WS_EX_TRANSPARENT);
  EXPECT_FALSE(GetWindowLongPtrW(pill.pill(), GWL_EXSTYLE) & WS_EX_TRANSPARENT);
  // Centred at the top of the main display.
  RECT rect{};
  GetWindowRect(pill.pill(), &rect);
  MONITORINFO info{sizeof(info)};
  GetMonitorInfoW(MonitorFromPoint(POINT{0, 0}, MONITOR_DEFAULTTOPRIMARY), &info);
  EXPECT_NEAR((rect.left + rect.right) / 2, (info.rcMonitor.left + info.rcMonitor.right) / 2, 1);
  EXPECT_LT(rect.top, info.rcMonitor.top + 40);

  POINT button = pill.ButtonCentre();
  LPARAM at = MAKELPARAM(button.x, button.y);
  SendMessageW(pill.pill(), WM_LBUTTONDOWN, MK_LBUTTON, at);
  SendMessageW(pill.pill(), WM_LBUTTONUP, 0, at);
  EXPECT_EQ(disconnects.load(), 1);
  // A click beside the button does nothing.
  SendMessageW(pill.pill(), WM_LBUTTONDOWN, MK_LBUTTON, MAKELPARAM(4, button.y));
  SendMessageW(pill.pill(), WM_LBUTTONUP, 0, MAKELPARAM(4, button.y));
  EXPECT_EQ(disconnects.load(), 1);

  pill.Update({});
  EXPECT_TRUE(Eventually([&] { return !IsWindowVisible(pill.pill()) && !IsWindowVisible(pill.frame()); }));
}
