#pragma once

#include <windows.h>

#include <chrono>
#include <functional>
#include <mutex>
#include <thread>

#include "stream/Clipboard.h"

namespace lobe {

// The PC's clipboard for clipboard sync: text (CF_UNICODETEXT) and pictures (the "PNG" format apps
// share, or a bitmap turned into PNG). What a password manager marks private is never read. All
// clipboard calls run on a thread of its own with a message-only window that keeps pumping, so a
// copy or paste in another app is never held up waiting on this one.
class WindowsClipboard : public stream::Pasteboard {
 public:
  WindowsClipboard();
  ~WindowsClipboard() override;

  uint64_t ChangeCount() override;
  std::optional<stream::ClipboardContent> Read() override;
  bool Write(const stream::ClipboardContent &content, std::string &error) override;

 private:
  // Runs `work` on the clipboard thread; false when it did not finish in time.
  bool Run(std::function<void()> work);
  void Loop(HANDLE ready);

  std::mutex mutex_;
  std::thread thread_;
  DWORD threadId_ = 0;
  HWND window_ = nullptr;
};

}  // namespace lobe
