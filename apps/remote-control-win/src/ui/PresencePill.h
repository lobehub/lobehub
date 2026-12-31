#pragma once

#include <windows.h>

#include <functional>
#include <memory>
#include <string>
#include <vector>

#include "helper/HelperProtocol.h"

namespace lobe::ui {

struct PillText {
  std::wstring name;     // in bold
  std::wstring message;  // after the name
  std::wstring button;
};

// "<name> 正在远程控制这台电脑" / "<name> is controlling this PC", with how many others when several
// viewers watch. Chinese for a zh locale, English otherwise.
PillText TextFor(const std::string &locale, const std::vector<helper::PublishingSession> &sessions);
// 12:34, or 1:02:03 past an hour.
std::wstring FormatElapsed(int64_t seconds);
// The language Windows shows (the system's, as SYSTEM has no user language of its own), as a locale.
std::string SystemLocale();

// What the person at the PC sees while someone controls it: a pill at the top of the main display
// ("● <viewer> 正在远程控制这台电脑 12:34 [断开]") and a frame around the display. Neither is in the
// picture the viewer gets (WDA_EXCLUDEFROMCAPTURE), neither takes the focus, and the frame lets
// clicks through. Runs its own UI thread.
class PresencePill {
 public:
  // `capturable`: diagnostics only, so a screenshot can show the pill.
  explicit PresencePill(std::function<void()> onDisconnect, bool capturable = false);
  ~PresencePill();

  void SetLocale(const std::string &locale);
  // Shown while anyone is watching; the timer counts from the earliest session.
  void Update(const std::vector<helper::PublishingSession> &sessions);

  // For tests: the windows, once shown.
  HWND pill() const;
  HWND frame() const;
  // The middle of the Disconnect button, in the pill's client coordinates.
  POINT ButtonCentre() const;

 private:
  struct Ui;
  std::unique_ptr<Ui> ui_;
};

}  // namespace lobe::ui
