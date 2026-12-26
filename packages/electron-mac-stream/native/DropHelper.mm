// lobehub-drop: drops files into whatever is under a point of the screen, as a person dragging
// them there with the mouse would, so an app gets them the way it gets any drop (a chat box attaches
// them, a Finder window copies them).
//
// A drag needs an app with a window under a mouse press, which the stream host (an Electron utility
// process with no NSApplication) cannot be. This small accessory app puts an invisible panel under
// the point, presses on it with a synthetic mouse down, starts the drag there, hides the panel, wiggles
// the pointer so the target sees the drag arrive and releases it.
//
// usage: lobehub-drop <x> <y> <file>...   x, y in global points, origin at the main display's top left
// Prints one JSON line {"dropped": bool, "app": "<owner of the window under the point>"} and exits 0
// when something took the files, 1 when nothing did, 2 on bad arguments and 3 when the drag could not
// start (no Accessibility, or another window took the press).

#import <AppKit/AppKit.h>
#include <unistd.h>

static const CGFloat kPanelSize = 32;
static const double kPressTimeout = 1.0;
static const double kDropTimeout = 8.0;

static CGPoint gTarget;
static NSArray<NSURL *> *gFiles;
static NSString *gApp;
static BOOL gPressed = NO;

static void Post(CGEventType type, CGPoint point) {
  CGEventSourceRef source = CGEventSourceCreate(kCGEventSourceStateHIDSystemState);
  CGEventRef event = CGEventCreateMouseEvent(source, type, point, kCGMouseButtonLeft);
  CGEventPost(kCGHIDEventTap, event);
  CFRelease(event);
  if (source) CFRelease(source);
}

static void After(double seconds, dispatch_block_t block) {
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(seconds * NSEC_PER_SEC)),
                 dispatch_get_main_queue(), block);
}

[[noreturn]] static void Finish(BOOL dropped, int code) {
  NSDictionary *result = @{@"app" : gApp ?: @"", @"dropped" : @(dropped)};
  NSData *json = [NSJSONSerialization dataWithJSONObject:result options:0 error:nil];
  fwrite(json.bytes, 1, json.length, stdout);
  fputc('\n', stdout);
  fflush(stdout);
  exit(code);
}

/** The app owning the frontmost ordinary window at the point, as the drop will find it. */
static NSString *AppAtPoint(CGPoint point) {
  CFArrayRef list = CGWindowListCopyWindowInfo(
      kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements, kCGNullWindowID);
  if (!list) return nil;
  NSString *found = nil;
  for (NSDictionary *window in (__bridge NSArray *)list) {
    if ([window[(id)kCGWindowLayer] intValue] != 0) continue;
    if ([window[(id)kCGWindowOwnerPID] intValue] == getpid()) continue;
    CGRect bounds;
    if (!CGRectMakeWithDictionaryRepresentation(
            (__bridge CFDictionaryRef)window[(id)kCGWindowBounds], &bounds))
      continue;
    if (CGRectContainsPoint(bounds, point)) {
      found = window[(id)kCGWindowOwnerName];
      break;
    }
  }
  CFRelease(list);
  return found;
}

@interface DropSourceView : NSView <NSDraggingSource>
@end

@implementation DropSourceView

- (BOOL)acceptsFirstMouse:(NSEvent *)event {
  return YES;
}

// Fully transparent pixels let the press through to the window below; this is invisible enough.
- (void)drawRect:(NSRect)rect {
  [[NSColor colorWithWhite:1 alpha:0.01] setFill];
  NSRectFill(rect);
}

// Copy only: a Finder window on the same volume would otherwise move the file out of Downloads.
- (NSDragOperation)draggingSession:(NSDraggingSession *)session
    sourceOperationMaskForDraggingContext:(NSDraggingContext)context {
  return NSDragOperationCopy;
}

- (void)mouseDown:(NSEvent *)event {
  if (gPressed) return;
  gPressed = YES;
  NSMutableArray<NSDraggingItem *> *items = [NSMutableArray array];
  CGFloat offset = 0;
  for (NSURL *url in gFiles) {
    NSDraggingItem *item = [[NSDraggingItem alloc] initWithPasteboardWriter:url];
    [item setDraggingFrame:NSMakeRect(offset, offset, kPanelSize, kPanelSize)
                  contents:[[NSWorkspace sharedWorkspace] iconForFile:url.path]];
    [items addObject:item];
    offset += 4;
  }
  [self beginDraggingSessionWithItems:items event:event source:self];
  self.window.ignoresMouseEvents = YES;
  dispatch_async(dispatch_get_main_queue(), ^{
    [self.window orderOut:nil];
  });
  // Away and back, so the target gets draggingEntered and draggingUpdated at the point itself.
  const CGFloat steps[][2] = {{12, 12}, {6, 6}, {2, 2}, {0, 0}, {0, 0}};
  for (int i = 0; i < 5; i++) {
    CGPoint point = CGPointMake(gTarget.x + steps[i][0], gTarget.y + steps[i][1]);
    After(0.05 * (i + 1), ^{
      Post(kCGEventLeftMouseDragged, point);
    });
  }
  After(0.45, ^{
    Post(kCGEventLeftMouseUp, gTarget);
  });
}

- (void)draggingSession:(NSDraggingSession *)session
           endedAtPoint:(NSPoint)screenPoint
              operation:(NSDragOperation)operation {
  BOOL dropped = operation != NSDragOperationNone;
  After(0.1, ^{
    Finish(dropped, dropped ? 0 : 1);
  });
}

@end

int main(int argc, const char *argv[]) {
  @autoreleasepool {
    if (argc < 4) {
      fprintf(stderr, "usage: lobehub-drop <x> <y> <file>...\n");
      return 2;
    }
    gTarget = CGPointMake(atof(argv[1]), atof(argv[2]));
    NSMutableArray<NSURL *> *files = [NSMutableArray array];
    for (int i = 3; i < argc; i++) {
      NSString *path = [NSString stringWithUTF8String:argv[i]];
      if (![[NSFileManager defaultManager] fileExistsAtPath:path]) {
        fprintf(stderr, "lobehub-drop: no such file: %s\n", argv[i]);
        return 2;
      }
      [files addObject:[NSURL fileURLWithPath:path]];
    }
    gFiles = files;
    gApp = AppAtPoint(gTarget);

    NSApplication *app = [NSApplication sharedApplication];
    [app setActivationPolicy:NSApplicationActivationPolicyAccessory];

    // Cocoa measures from the bottom left of the main display, CoreGraphics from its top left.
    CGFloat mainHeight = NSScreen.screens.firstObject.frame.size.height;
    NSPanel *panel = [[NSPanel alloc]
        initWithContentRect:NSMakeRect(gTarget.x - kPanelSize / 2,
                                       mainHeight - gTarget.y - kPanelSize / 2, kPanelSize,
                                       kPanelSize)
                  styleMask:NSWindowStyleMaskBorderless | NSWindowStyleMaskNonactivatingPanel
                    backing:NSBackingStoreBuffered
                      defer:NO];
    panel.level = NSScreenSaverWindowLevel;
    panel.opaque = NO;
    panel.backgroundColor = NSColor.clearColor;
    panel.hasShadow = NO;
    panel.contentView = [[DropSourceView alloc]
        initWithFrame:NSMakeRect(0, 0, kPanelSize, kPanelSize)];
    [panel orderFrontRegardless];

    After(0.15, ^{
      Post(kCGEventMouseMoved, gTarget);
      usleep(20000);
      Post(kCGEventLeftMouseDown, gTarget);
    });
    // The press went elsewhere: release it there rather than leave the button held.
    After(0.15 + kPressTimeout, ^{
      if (gPressed) return;
      Post(kCGEventLeftMouseUp, gTarget);
      Finish(NO, 3);
    });
    After(kDropTimeout, ^{
      Finish(NO, 3);
    });
    [app run];
  }
  return 0;
}
