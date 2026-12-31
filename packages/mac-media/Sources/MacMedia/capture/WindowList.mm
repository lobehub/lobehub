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
  // ScreenCaptureKit lists windows in no set order; the window server's list is front to back.
  // Its alpha also tells which windows are there but invisible (an app's fully transparent ones).
  NSMutableDictionary<NSNumber *, NSNumber *> *depth = [NSMutableDictionary dictionary];
  NSMutableSet<NSNumber *> *invisible = [NSMutableSet set];
  CFArrayRef stack = CGWindowListCopyWindowInfo(
      kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements, kCGNullWindowID);
  if (stack) {
    NSInteger index = 0;
    for (NSDictionary *info in (__bridge NSArray *)stack) {
      NSNumber *number = info[(__bridge NSString *)kCGWindowNumber];
      if (!number) continue;
      depth[number] = @(index++);
      if ([info[(__bridge NSString *)kCGWindowAlpha] doubleValue] <= 0) [invisible addObject:number];
    }
    CFRelease(stack);
  }
  std::vector<std::pair<NSInteger, WindowInfo>> ordered;
  for (SCWindow *window in content.windows) {
    if (window.windowLayer != 0 || !window.isOnScreen || !window.owningApplication) continue;
    if ([invisible containsObject:@(window.windowID)]) continue;
    if (window.frame.size.width < kMinWindowSide || window.frame.size.height < kMinWindowSide) continue;
    WindowInfo info;
    info.id = window.windowID;
    info.pid = window.owningApplication.processID;
    info.app = Utf8(window.owningApplication.applicationName);
    info.bundleId = Utf8(window.owningApplication.bundleIdentifier);
    info.title = Utf8(window.title);
    info.frame = window.frame;
    NSNumber *at = depth[@(window.windowID)];
    ordered.emplace_back(at ? at.integerValue : NSIntegerMax, info);
  }
  std::stable_sort(ordered.begin(), ordered.end(), [](const auto &a, const auto &b) { return a.first < b.first; });
  for (auto &entry : ordered) windows.push_back(entry.second);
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

bool WindowButtonsFrame(uint32_t windowId, CGRect *frame) {
  return WithAXWindow(windowId, ^bool(AXUIElementRef, AXUIElementRef window) {
    CGRect all = CGRectNull;
    for (CFStringRef attribute : {kAXCloseButtonAttribute, kAXMinimizeButtonAttribute, kAXZoomButtonAttribute}) {
      AXUIElementRef button = nullptr;
      if (AXUIElementCopyAttributeValue(window, attribute, (CFTypeRef *)&button) != kAXErrorSuccess || !button) continue;
      AXValueRef position = nullptr, size = nullptr;
      CGPoint origin;
      CGSize extent;
      if (AXUIElementCopyAttributeValue(button, kAXPositionAttribute, (CFTypeRef *)&position) == kAXErrorSuccess && position &&
          AXUIElementCopyAttributeValue(button, kAXSizeAttribute, (CFTypeRef *)&size) == kAXErrorSuccess && size &&
          AXValueGetValue(position, (AXValueType)kAXValueCGPointType, &origin) &&
          AXValueGetValue(size, (AXValueType)kAXValueCGSizeType, &extent) && extent.width > 0 && extent.height > 0) {
        all = CGRectUnion(all, CGRectMake(origin.x, origin.y, extent.width, extent.height));
      }
      if (position) CFRelease(position);
      if (size) CFRelease(size);
      CFRelease(button);
    }
    if (CGRectIsNull(all)) return false;
    *frame = all;
    return true;
  });
}

std::vector<WindowInfo> WindowsOfProcesses(const std::vector<int> &pids) {
  std::vector<WindowInfo> windows;
  CFArrayRef list = CGWindowListCopyWindowInfo(kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements, kCGNullWindowID);
  if (!list) return windows;
  for (NSDictionary *info in (__bridge NSArray *)list) {
    const int pid = [info[(__bridge NSString *)kCGWindowOwnerPID] intValue];
    if (std::find(pids.begin(), pids.end(), pid) == pids.end()) continue;
    if ([info[(__bridge NSString *)kCGWindowAlpha] doubleValue] <= 0) continue;
    CGRect bounds;
    NSDictionary *rect = info[(__bridge NSString *)kCGWindowBounds];
    if (!rect || !CGRectMakeWithDictionaryRepresentation((__bridge CFDictionaryRef)rect, &bounds)) continue;
    if (bounds.size.width < 8 || bounds.size.height < 8) continue;
    WindowInfo window;
    window.id = [info[(__bridge NSString *)kCGWindowNumber] unsignedIntValue];
    window.pid = pid;
    window.app = Utf8(info[(__bridge NSString *)kCGWindowOwnerName]);
    window.frame = bounds;
    window.layer = [info[(__bridge NSString *)kCGWindowLayer] intValue];
    windows.push_back(window);
  }
  CFRelease(list);
  return windows;
}

int WindowOwner(uint32_t windowId) { return OwnerPid(windowId); }

namespace {

/** One thread whose run loop carries every window observer's source. */
CFRunLoopRef ObserverRunLoop() {
  static CFRunLoopRef loop = nullptr;
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    dispatch_semaphore_t ready = dispatch_semaphore_create(0);
    NSThread *thread = [[NSThread alloc] initWithBlock:^{
      loop = CFRunLoopGetCurrent();
      // A source that never fires keeps the run loop from returning at once.
      CFRunLoopSourceContext context = {};
      CFRunLoopSourceRef keep = CFRunLoopSourceCreate(nullptr, 0, &context);
      CFRunLoopAddSource(loop, keep, kCFRunLoopDefaultMode);
      dispatch_semaphore_signal(ready);
      CFRunLoopRun();
    }];
    thread.name = @"lobehub.window-observer";
    [thread start];
    dispatch_semaphore_wait(ready, DISPATCH_TIME_FOREVER);
  });
  return loop;
}

void ObserverCallback(AXObserverRef, AXUIElementRef, CFStringRef, void *refcon) {
  auto block = (__bridge void (^)())refcon;
  block();
}

}  // namespace

WindowObserver::WindowObserver(int pid, void (^onChange)()) : pid_(pid), onChange_([onChange copy]) {
  if (AXObserverCreate(pid, ObserverCallback, &observer_) != kAXErrorSuccess) {
    observer_ = nullptr;
    return;
  }
  app_ = AXUIElementCreateApplication(pid);
  for (CFStringRef name : {kAXWindowCreatedNotification, kAXWindowMovedNotification, kAXWindowResizedNotification,
                           kAXTitleChangedNotification, kAXWindowMiniaturizedNotification, kAXFocusedWindowChangedNotification}) {
    AXObserverAddNotification(observer_, app_, name, (__bridge void *)onChange_);
  }
  CFRunLoopSourceRef source = AXObserverGetRunLoopSource(observer_);
  CFRunLoopRef loop = ObserverRunLoop();
  CFRetain(source);
  CFRunLoopPerformBlock(loop, kCFRunLoopDefaultMode, ^{
    CFRunLoopAddSource(loop, source, kCFRunLoopDefaultMode);
    CFRelease(source);
  });
  CFRunLoopWakeUp(loop);
}

void WindowObserver::Stop() {
  if (!observer_) return;
  CFRunLoopSourceRef source = AXObserverGetRunLoopSource(observer_);
  CFRunLoopRef loop = ObserverRunLoop();
  AXObserverRef observer = observer_;
  AXUIElementRef app = app_;
  void (^onChange)() = onChange_;
  observer_ = nullptr;
  app_ = nullptr;
  // Removed on the observer thread, so no callback runs after the objects are gone.
  CFRunLoopPerformBlock(loop, kCFRunLoopDefaultMode, ^{
    CFRunLoopRemoveSource(loop, source, kCFRunLoopDefaultMode);
    CFRelease(observer);
    if (app) CFRelease(app);
    (void)onChange;
  });
  CFRunLoopWakeUp(loop);
}

WindowObserver::~WindowObserver() { Stop(); }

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
