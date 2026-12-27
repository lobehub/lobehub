#import "WindowList.h"

#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>
#import <ScreenCaptureKit/ScreenCaptureKit.h>

// Private but stable since 10.x (used by window managers): the CGWindowID of an AX window element.
extern "C" AXError _AXUIElementGetWindow(AXUIElementRef element, CGWindowID *windowId);

namespace lobestream {

namespace {

constexpr int64_t kListTimeoutNs = 5 * NSEC_PER_SEC;
constexpr CGFloat kMinWindowSide = 48;

std::string Utf8(NSString *value) { return value ? std::string(value.UTF8String) : std::string(); }

int OwnerPid(uint32_t windowId) {
  CFArrayRef list = CGWindowListCopyWindowInfo(kCGWindowListOptionIncludingWindow, windowId);
  if (!list) return 0;
  int pid = 0;
  if (CFArrayGetCount(list) > 0) {
    NSDictionary *info = (__bridge NSDictionary *)CFArrayGetValueAtIndex(list, 0);
    pid = [info[(__bridge NSString *)kCGWindowOwnerPID] intValue];
  }
  CFRelease(list);
  return pid;
}

}  // namespace

std::vector<WindowInfo> ListWindows(std::string *error) {
  __block SCShareableContent *content = nil;
  __block NSError *contentError = nil;
  dispatch_semaphore_t listed = dispatch_semaphore_create(0);
  [SCShareableContent getShareableContentExcludingDesktopWindows:YES
                                             onScreenWindowsOnly:YES
                                               completionHandler:^(SCShareableContent *result, NSError *failure) {
                                                 content = result;
                                                 contentError = failure;
                                                 dispatch_semaphore_signal(listed);
                                               }];
  std::vector<WindowInfo> windows;
  if (dispatch_semaphore_wait(listed, dispatch_time(DISPATCH_TIME_NOW, kListTimeoutNs)) != 0) {
    *error = "Listing windows timed out";
    return windows;
  }
  if (!content) {
    *error = std::string("Listing windows failed: ") +
             (contentError ? contentError.localizedDescription.UTF8String : "unknown error");
    return windows;
  }
  for (SCWindow *window in content.windows) {
    if (window.windowLayer != 0 || !window.isOnScreen || !window.owningApplication) continue;
    if (window.frame.size.width < kMinWindowSide || window.frame.size.height < kMinWindowSide) continue;
    WindowInfo info;
    info.id = window.windowID;
    info.pid = window.owningApplication.processID;
    info.app = Utf8(window.owningApplication.applicationName);
    info.bundleId = Utf8(window.owningApplication.bundleIdentifier);
    info.title = Utf8(window.title);
    info.frame = window.frame;
    windows.push_back(info);
  }
  return windows;
}

bool WindowFrame(uint32_t windowId, CGRect *frame, std::optional<std::string> *title) {
  CFArrayRef list = CGWindowListCopyWindowInfo(kCGWindowListOptionIncludingWindow, windowId);
  if (!list) return false;
  bool found = false;
  if (CFArrayGetCount(list) > 0) {
    NSDictionary *info = (__bridge NSDictionary *)CFArrayGetValueAtIndex(list, 0);
    if (title) {
      NSString *name = info[(__bridge NSString *)kCGWindowName];
      if (name) *title = Utf8(name);
    }
    NSDictionary *bounds = info[(__bridge NSString *)kCGWindowBounds];
    found = bounds && CGRectMakeWithDictionaryRepresentation((__bridge CFDictionaryRef)bounds, frame);
  }
  CFRelease(list);
  return found;
}

bool WindowAtPoint(CGPoint point, WindowInfo *window) {
  CFArrayRef list = CGWindowListCopyWindowInfo(
      kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements, kCGNullWindowID);
  if (!list) return false;
  bool found = false;
  const int self = getpid();
  // Front to back, so the first window that contains the point is the one on top there.
  for (NSDictionary *info in (__bridge NSArray *)list) {
    if ([info[(__bridge NSString *)kCGWindowLayer] intValue] != 0) continue;
    if ([info[(__bridge NSString *)kCGWindowAlpha] doubleValue] <= 0) continue;
    const int pid = [info[(__bridge NSString *)kCGWindowOwnerPID] intValue];
    if (pid == self) continue;
    CGRect bounds;
    NSDictionary *rect = info[(__bridge NSString *)kCGWindowBounds];
    if (!rect || !CGRectMakeWithDictionaryRepresentation((__bridge CFDictionaryRef)rect, &bounds)) continue;
    if (!CGRectContainsPoint(bounds, point)) continue;
    window->id = [info[(__bridge NSString *)kCGWindowNumber] unsignedIntValue];
    window->pid = pid;
    window->app = Utf8(info[(__bridge NSString *)kCGWindowOwnerName]);
    window->frame = bounds;
    found = true;
    break;
  }
  CFRelease(list);
  return found;
}

/** Runs `body` with the accessibility element of the window, when there is one. */
static bool WithAXWindow(uint32_t windowId, bool (^body)(AXUIElementRef app, AXUIElementRef window)) {
  int pid = OwnerPid(windowId);
  if (pid <= 0) return false;
  AXUIElementRef app = AXUIElementCreateApplication(pid);
  if (!app) return false;
  bool done = false;
  CFArrayRef windows = nullptr;
  if (AXUIElementCopyAttributeValue(app, kAXWindowsAttribute, (CFTypeRef *)&windows) == kAXErrorSuccess && windows) {
    for (CFIndex i = 0; i < CFArrayGetCount(windows); i++) {
      AXUIElementRef window = (AXUIElementRef)CFArrayGetValueAtIndex(windows, i);
      CGWindowID candidate = 0;
      if (_AXUIElementGetWindow(window, &candidate) != kAXErrorSuccess || candidate != windowId) continue;
      done = body(app, window);
      break;
    }
    CFRelease(windows);
  }
  CFRelease(app);
  return done;
}

bool SetWindowFrame(uint32_t windowId, CGRect frame) {
  return WithAXWindow(windowId, ^bool(AXUIElementRef, AXUIElementRef window) {
    CGPoint origin = frame.origin;
    CGSize size = frame.size;
    AXValueRef position = AXValueCreate((AXValueType)kAXValueCGPointType, &origin);
    AXValueRef extent = AXValueCreate((AXValueType)kAXValueCGSizeType, &size);
    // Size, move, size again: a window that cannot grow where it is grows after the move.
    bool sized = AXUIElementSetAttributeValue(window, kAXSizeAttribute, extent) == kAXErrorSuccess;
    bool moved = AXUIElementSetAttributeValue(window, kAXPositionAttribute, position) == kAXErrorSuccess;
    AXUIElementSetAttributeValue(window, kAXSizeAttribute, extent);
    CFRelease(position);
    CFRelease(extent);
    return sized || moved;
  });
}

bool PerformWindowAction(uint32_t windowId, WindowAction action) {
  return WithAXWindow(windowId, ^bool(AXUIElementRef, AXUIElementRef window) {
    CFStringRef attribute = action == WindowAction::Close ? kAXCloseButtonAttribute
                            : action == WindowAction::Minimize ? kAXMinimizeButtonAttribute
                                                               : kAXZoomButtonAttribute;
    AXUIElementRef button = nullptr;
    if (AXUIElementCopyAttributeValue(window, attribute, (CFTypeRef *)&button) != kAXErrorSuccess || !button) {
      // No button (a panel): minimizing still works through the attribute.
      return action == WindowAction::Minimize &&
             AXUIElementSetAttributeValue(window, kAXMinimizedAttribute, kCFBooleanTrue) == kAXErrorSuccess;
    }
    bool pressed = AXUIElementPerformAction(button, kAXPressAction) == kAXErrorSuccess;
    CFRelease(button);
    return pressed;
  });
}

bool FocusWindow(uint32_t windowId) {
  int pid = OwnerPid(windowId);
  if (pid <= 0) return false;
  AXUIElementRef app = AXUIElementCreateApplication(pid);
  if (!app) return false;
  // Setting AXFrontmost works from a background process, where NSRunningApplication activation
  // is refused since macOS 14.
  AXUIElementSetAttributeValue(app, kAXFrontmostAttribute, kCFBooleanTrue);
  bool raised = false;
  CFArrayRef windows = nullptr;
  if (AXUIElementCopyAttributeValue(app, kAXWindowsAttribute, (CFTypeRef *)&windows) == kAXErrorSuccess && windows) {
    for (CFIndex i = 0; i < CFArrayGetCount(windows); i++) {
      AXUIElementRef window = (AXUIElementRef)CFArrayGetValueAtIndex(windows, i);
      CGWindowID candidate = 0;
      if (_AXUIElementGetWindow(window, &candidate) != kAXErrorSuccess || candidate != windowId) continue;
      AXUIElementPerformAction(window, kAXRaiseAction);
      AXUIElementSetAttributeValue(window, kAXMainAttribute, kCFBooleanTrue);
      raised = true;
      break;
    }
    CFRelease(windows);
  }
  CFRelease(app);
  return raised;
}

}  // namespace lobestream
