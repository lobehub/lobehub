#pragma once

#import <CoreGraphics/CoreGraphics.h>

#include <atomic>
#include <string>
#include <thread>

namespace lobestream {

// Takes the keyboard from macOS for this app: an event tap at the head of the session swallows
// every key down and up before the system acts on its shortcuts (⌘Tab, ⌘Space, Mission Control,
// screenshots) and posts it to this process instead, where the focused window gets it as an
// ordinary key event. Modifier changes pass through untouched, so the system's modifier state
// stays right. Keys are only taken while this app is frontmost.
//
// The tap runs on its own thread: a busy JS thread would otherwise time it out and stall typing
// everywhere. Needs Input Monitoring and Accessibility (System & App Protection Override on 27.3).
class KeyCapture {
 public:
  static bool HasListenAccess();
  static bool HasPostAccess();
  // Asks for whichever is missing; also lists the app in System Settings.
  static void RequestAccess();

  ~KeyCapture();

  // False with `error` set when the tap cannot be created (a permission is missing).
  bool Start(std::string *error);
  void Stop();

 private:
  static CGEventRef OnEvent(CGEventTapProxy proxy, CGEventType type, CGEventRef event, void *self);
  void Run();

  CFMachPortRef tap_ = nullptr;
  CFRunLoopRef loop_ = nullptr;
  std::thread thread_;
  std::atomic<bool> stopping_{false};
};

}  // namespace lobestream
