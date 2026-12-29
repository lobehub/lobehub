#import "KeyCapture.h"

#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>

#include <condition_variable>
#include <mutex>
#include <unistd.h>

namespace lobestream {

namespace {

// Stamped on the copies posted back to this process, so the tap lets them through.
constexpr int64_t kRepostedMark = 0x4c4f4245;  // 'LOBE'

bool IsFrontmost() {
  return NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier == getpid();
}

}  // namespace

bool KeyCapture::HasListenAccess() { return CGPreflightListenEventAccess(); }

bool KeyCapture::HasPostAccess() { return CGPreflightPostEventAccess(); }

void KeyCapture::RequestAccess() {
  if (!CGPreflightListenEventAccess()) CGRequestListenEventAccess();
  if (!CGPreflightPostEventAccess()) CGRequestPostEventAccess();
}

KeyCapture::~KeyCapture() { Stop(); }

CGEventRef KeyCapture::OnEvent(CGEventTapProxy, CGEventType type, CGEventRef event, void *context) {
  auto *self = static_cast<KeyCapture *>(context);
  // The system turns a slow tap off; turn it back on rather than lose the keyboard silently.
  if (type == kCGEventTapDisabledByTimeout || type == kCGEventTapDisabledByUserInput) {
    if (!self->stopping_ && self->tap_) CGEventTapEnable(self->tap_, true);
    return event;
  }
  if (type != kCGEventKeyDown && type != kCGEventKeyUp) return event;
  if (CGEventGetIntegerValueField(event, kCGEventSourceUserData) == kRepostedMark) return event;
  if (self->stopping_ || !IsFrontmost()) return event;

  CGEventRef copy = CGEventCreateCopy(event);
  if (!copy) return event;
  CGEventSetIntegerValueField(copy, kCGEventSourceUserData, kRepostedMark);
  CGEventPostToPid(getpid(), copy);
  CFRelease(copy);
  return nullptr;
}

bool KeyCapture::Start(std::string *error) {
  if (thread_.joinable()) return true;
  std::mutex mutex;
  std::condition_variable ready;
  bool done = false;
  bool ok = false;

  stopping_ = false;
  thread_ = std::thread([&, this] {
    CGEventMask mask = CGEventMaskBit(kCGEventKeyDown) | CGEventMaskBit(kCGEventKeyUp);
    tap_ = CGEventTapCreate(kCGSessionEventTap, kCGHeadInsertEventTap, kCGEventTapOptionDefault, mask,
                            &KeyCapture::OnEvent, this);
    CFRunLoopSourceRef source = nullptr;
    if (tap_) {
      source = CFMachPortCreateRunLoopSource(kCFAllocatorDefault, tap_, 0);
      loop_ = CFRunLoopGetCurrent();
      CFRetain(loop_);
      CFRunLoopAddSource(loop_, source, kCFRunLoopCommonModes);
      CGEventTapEnable(tap_, true);
    }
    {
      std::lock_guard<std::mutex> lock(mutex);
      ok = tap_ != nullptr;
      done = true;
    }
    ready.notify_one();
    if (!tap_) return;
    // A stop sent before the loop runs would be lost, so the loop also wakes to check the flag.
    while (!stopping_) CFRunLoopRunInMode(kCFRunLoopDefaultMode, 0.25, false);
    CGEventTapEnable(tap_, false);
    CFRunLoopRemoveSource(loop_, source, kCFRunLoopCommonModes);
    CFRelease(source);
    CFMachPortInvalidate(tap_);
  });

  std::unique_lock<std::mutex> lock(mutex);
  ready.wait(lock, [&] { return done; });
  if (!ok) {
    thread_.join();
    if (error) *error = "Cannot create the keyboard event tap: Input Monitoring or Accessibility is not allowed";
  }
  return ok;
}

void KeyCapture::Stop() {
  if (!thread_.joinable()) return;
  stopping_ = true;
  if (loop_) CFRunLoopStop(loop_);
  thread_.join();
  if (tap_) CFRelease(tap_);
  tap_ = nullptr;
  if (loop_) CFRelease(loop_);
  loop_ = nullptr;
}

}  // namespace lobestream
