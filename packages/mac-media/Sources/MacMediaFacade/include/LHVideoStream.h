#import <CoreGraphics/CoreGraphics.h>
#import <Foundation/Foundation.h>
#import <CoreVideo/CoreVideo.h>

// An Objective-C face on the C++ capture and encode code, for Swift (apps/stream-mac): the same
// pipeline packages/electron-mac-stream's VideoStream runs (DisplaySource → VideoEncoder).

NS_ASSUME_NONNULL_BEGIN

typedef NS_ENUM(NSInteger, LHVideoCodec) {
  LHVideoCodecH264 = 0,
  LHVideoCodecHEVC = 1,
};

/** One encoded access unit. */
@interface LHEncodedFrame : NSObject
/** AVCC: a 4-byte big-endian length before each NAL unit. */
@property(nonatomic, readonly) NSData *data;
/** Raw parameter sets (SPS/PPS, or VPS/SPS/PPS); only on keyframes. */
@property(nonatomic, readonly) NSArray<NSData *> *paramSets;
@property(nonatomic, readonly) BOOL key;
/** Microseconds on the encoder's clock (mach time). */
@property(nonatomic, readonly) double captureUs;
@property(nonatomic, readonly) double encodedUs;
@property(nonatomic, readonly) NSInteger width;
@property(nonatomic, readonly) NSInteger height;
@end

/**
 * Captures the main display, or one window, scaled to width × height, and encodes it. Frames and
 * events arrive on queues of the stream's own. An event is a dictionary with a "type" (such as
 * "stopped", with a "message").
 */
@interface LHVideoStream : NSObject
- (nullable instancetype)initWithWidth:(NSInteger)width
                                height:(NSInteger)height
                              windowId:(uint32_t)windowId
                                 codec:(LHVideoCodec)codec
                               bitrate:(NSInteger)bitrate
                               onFrame:(void (^)(LHEncodedFrame *frame))onFrame
                               onEvent:(void (^)(NSDictionary<NSString *, id> *event))onEvent
                               onAudio:(void (^_Nullable)(NSData *opusPacket, double captureUs))onAudio
                        onWindowPixels:(BOOL (^_Nullable)(CVPixelBufferRef source, CVPixelBufferRef opaque, double captureUs))onWindowPixels
                                 error:(NSError **)error NS_DESIGNATED_INITIALIZER;
- (instancetype)init NS_UNAVAILABLE;

/** A booted iOS Simulator's screen at its own size; a foldable reports which display it shows
 with a {"type": "panel", "screenId", "sideways"} event. */
- (nullable instancetype)initWithSimulator:(NSString *)udid
                              developerDir:(NSString *)developerDir
                                     codec:(LHVideoCodec)codec
                                   bitrate:(NSInteger)bitrate
                                   onFrame:(void (^)(LHEncodedFrame *frame))onFrame
                                   onEvent:(void (^)(NSDictionary<NSString *, id> *event))onEvent
                                     error:(NSError **)error;

/** The next frame is a keyframe; a still screen hands its last frame over again to become it. */
- (void)requestKeyframe;
- (void)resizeWindowToWidth:(NSInteger)width height:(NSInteger)height completion:(void (^)(BOOL))completion
    NS_SWIFT_NAME(resizeWindow(width:height:completion:));
/** Re-encode the latest picture with fresh rate control, keeping the capture running. */
- (void)refreshEncoder;
- (void)setBitrate:(NSInteger)bitsPerSecond;
/** Stops capture and drains the encoder; no callback runs after it returns. */
- (void)close;

@property(nonatomic, readonly) NSInteger encoderInputs;
@property(nonatomic, readonly) NSInteger encoderDropped;
@property(nonatomic, readonly) NSInteger encoderOutputErrors;
/** 20 ms Opus packets encoded from what the Mac plays (given onAudio). */
@property(nonatomic, readonly) NSInteger audioPackets;
@end

/** Touches, keys, hardware buttons and a foldable's hinge into a booted Simulator (its HID service;
 no window, focus or permission). Events: {"type": "hid-ready"} and {"type": "hid-error", "message"}. */
@interface LHSimulatorInput : NSObject
- (nullable instancetype)initWithUdid:(NSString *)udid
                         developerDir:(NSString *)developerDir
                              onEvent:(void (^)(NSDictionary<NSString *, id> *event))onEvent
                                error:(NSError **)error;
- (instancetype)init NS_UNAVAILABLE;
/** phase 0 down, 1 move, 2 up; points are NSValue CGPoints, 0..1 of the unrotated screen from the top left. */
- (void)touchPhase:(NSInteger)phase points:(NSArray<NSValue *> *)points screenId:(uint32_t)screenId;
/** A HID consumer-page button (Home 0x40, Lock 0x30, Siri 0xcf, volume 0xe9 / 0xea). */
- (void)buttonUsage:(uint16_t)usage down:(BOOL)down;
/** A USB HID keyboard usage (page 0x07). */
- (void)key:(uint16_t)usage down:(BOOL)down;
/** Opens a foldable from 0 (closed) to 180 degrees. */
- (void)hinge:(double)degrees;
- (void)close;
@end

/** The sound of one process tree (a Simulator's launchd_sim), as 20 ms Opus packets. */
@interface LHAudioTap : NSObject
- (nullable instancetype)initWithRootPid:(pid_t)rootPid
                                onPacket:(void (^)(NSData *opusPacket, double captureUs))onPacket
                                 onEvent:(void (^)(NSDictionary<NSString *, id> *event))onEvent
                                   error:(NSError **)error;
- (instancetype)init NS_UNAVAILABLE;
- (void)close;
@end

/** The system cursor's current shape. */
@interface LHCursorShape : NSObject
/** Identifies the shape; the same shape has the same hash. */
@property(nonatomic, readonly) NSString *shapeHash;
@property(nonatomic, readonly) double hotX;
@property(nonatomic, readonly) double hotY;
@property(nonatomic, readonly) double width;
@property(nonatomic, readonly) double height;
/** PNG; empty when the shape is the one "knownHash" named. */
@property(nonatomic, readonly) NSData *png;
+ (nullable LHCursorShape *)currentKnowing:(nullable NSString *)knownHash NS_SWIFT_NAME(current(knowing:));
@end

/** The session lock and the display's sleep. */
@interface LHScreenLock : NSObject
@property(class, nonatomic, readonly) BOOL isLocked;
@property(class, nonatomic, readonly) BOOL isDisplayAsleep;
/** Wakes the display as a key press would. */
+ (void)declareUserActivity;
+ (void)typeText:(NSString *)text;
+ (void)tapKey:(uint16_t)keyCode;
+ (void)lock;
@end

/** The main display and the Screen Recording permission. */
@interface LHDisplay : NSObject
/** Global coordinates, in points. */
@property(class, nonatomic, readonly) CGRect mainFrame;
/** Native pixels of the current display mode. */
@property(class, nonatomic, readonly) CGSize mainPixels;
/** Whether this process may capture the screen. Does not prompt. */
@property(class, nonatomic, readonly) BOOL hasScreenRecordingAccess;
/** Prompts the first time and always lists the app under Screen Recording. */
+ (BOOL)requestScreenRecordingAccess;
@end

/** A normal window on screen that ScreenCaptureKit can capture. */
@interface LHWindowInfo : NSObject
@property(nonatomic, readonly) uint32_t windowId;
@property(nonatomic, readonly) pid_t pid;
@property(nonatomic, readonly) NSString *app;
@property(nonatomic, readonly) NSString *bundleId;
@property(nonatomic, readonly) NSString *title;
/** Global coordinates, in points. */
@property(nonatomic, readonly) CGRect frame;
/** 0 for normal windows; menus, popovers and panels sit higher. */
@property(nonatomic, readonly) NSInteger layer;
@end

/** A display only this process sees windows on (private CGVirtualDisplay), HiDPI; it goes away with
 `close` or the process. nil where macOS does not allow one. */
@interface LHVirtualDisplay : NSObject
- (nullable instancetype)initWithWidth:(NSUInteger)width height:(NSUInteger)height name:(NSString *)name;
@property(nonatomic, readonly) CGDirectDisplayID displayId;
/** Global points; CGRectNull once closed. */
@property(nonatomic, readonly) CGRect bounds;
@property(nonatomic, readonly) CGSize pixels;
- (void)close;
@end

/** Tells when accessibility reports a window of a process created, moved, resized, retitled,
 minimized or focused. Needs Accessibility; `started` is NO without it. */
@interface LHWindowObserver : NSObject
- (instancetype)initWithPid:(pid_t)pid onChange:(void (^)(void))onChange;
@property(nonatomic, readonly) BOOL started;
- (void)stop;
@end

@interface LHWindows : NSObject
/** Front to back; nil with an error when they cannot be listed (no Screen Recording). */
+ (nullable NSArray<LHWindowInfo *> *)listWithError:(NSError **)error NS_SWIFT_NAME(list());
/** Where the window is now; NO once it is gone. */
+ (BOOL)frameOfWindow:(uint32_t)windowId
                frame:(CGRect *)frame
                title:(NSString *_Nullable *_Nullable)title NS_SWIFT_NAME(frameOfWindow(_:frame:title:));
/** Brings the window and its app to the front. Needs Accessibility. */
+ (BOOL)focusWindow:(uint32_t)windowId NS_SWIFT_NAME(focusWindow(_:));
/** Every on-screen window of these processes, any layer, front to back; no titles. Works while locked. */
+ (NSArray<LHWindowInfo *> *)windowsOfProcesses:(NSArray<NSNumber *> *)pids NS_SWIFT_NAME(windows(ofProcesses:));
/** The process that owns a window; 0 when it is gone. */
+ (pid_t)ownerOfWindow:(uint32_t)windowId NS_SWIFT_NAME(owner(ofWindow:));
/** Moves and resizes a window (global points, origin top left) through accessibility. */
+ (BOOL)setFrameOfWindow:(uint32_t)windowId frame:(CGRect)frame NS_SWIFT_NAME(setFrame(ofWindow:frame:));
/** Presses a window's close (0), minimize (1) or zoom (2) button. */
+ (BOOL)performAction:(NSInteger)action onWindow:(uint32_t)windowId NS_SWIFT_NAME(perform(_:onWindow:));
/** Where its close, minimize and zoom buttons are together (global points); NO without them. Needs Accessibility. */
+ (BOOL)buttonsOfWindow:(uint32_t)windowId frame:(CGRect *)frame NS_SWIFT_NAME(buttons(ofWindow:frame:));
@end

/**
 * Mouse and keyboard into this Mac's session, as from hardware (CGEventPost). Points are 0..1 of
 * the main display, or global points once made with global = YES. Whatever is still held is
 * released on close. Needs Accessibility; without it the system drops the events.
 */
/** A trackpad scroll's or gesture's phase; none for a mouse wheel and single-event gestures. */
typedef NS_ENUM(NSInteger, LHInputPhase) {
  LHInputPhaseNone,
  LHInputPhaseBegan,
  LHInputPhaseChanged,
  LHInputPhaseEnded,
  LHInputPhaseCancelled,
  LHInputPhaseMayBegin,
};
/** The scroll that coasts on after the fingers lift. */
typedef NS_ENUM(NSInteger, LHMomentumPhase) {
  LHMomentumPhaseNone,
  LHMomentumPhaseBegan,
  LHMomentumPhaseChanged,
  LHMomentumPhaseEnded,
};
typedef NS_ENUM(NSInteger, LHGestureKind) {
  LHGestureKindMagnify,
  LHGestureKindRotate,
  LHGestureKindSmartMagnify,
  LHGestureKindSwipe,
};

@interface LHDisplayInput : NSObject
@property(class, nonatomic, readonly) BOOL hasAccessibilityAccess;
+ (BOOL)requestAccessibilityAccess;
- (instancetype)initWithGlobalPoints:(BOOL)global NS_DESIGNATED_INITIALIZER;
- (instancetype)init NS_UNAVAILABLE;
- (void)moveToX:(double)x y:(double)y;
/** button: 0 left, 1 right, 2 middle. */
- (void)button:(NSInteger)button down:(BOOL)down x:(double)x y:(double)y;
- (void)wheelDx:(double)dx
            dy:(double)dy
             x:(double)x
             y:(double)y
         phase:(LHInputPhase)phase
      momentum:(LHMomentumPhase)momentum NS_SWIFT_NAME(wheel(dx:dy:x:y:phase:momentum:));
/** magnify: the change in scale; rotate: degrees; swipe: -1, 0 or 1 an axis, as NSEvent's deltas. */
- (void)gesture:(LHGestureKind)kind
          phase:(LHInputPhase)phase
          value:(double)value
         swipeX:(double)swipeX
         swipeY:(double)swipeY
              x:(double)x
              y:(double)y NS_SWIFT_NAME(gesture(_:phase:value:swipeX:swipeY:x:y:));
/** The events those post, for a test to read back through NSEvent. */
+ (CGEventRef)scrollEventDx:(double)dx
                         dy:(double)dy
                      phase:(LHInputPhase)phase
                   momentum:(LHMomentumPhase)momentum CF_RETURNS_RETAINED NS_SWIFT_NAME(scrollEvent(dx:dy:phase:momentum:));
+ (CGEventRef)gestureEvent:(LHGestureKind)kind
                     phase:(LHInputPhase)phase
                     value:(double)value
                    swipeX:(double)swipeX
                    swipeY:(double)swipeY CF_RETURNS_RETAINED NS_SWIFT_NAME(gestureEvent(_:phase:value:swipeX:swipeY:));
/** A macOS virtual key code (kVK_*). */
- (void)key:(uint16_t)keyCode down:(BOOL)down;
/** The flags a keyboard gives this key besides the modifiers (CGEventFlags: Fn, numeric pad). */
+ (uint64_t)hardwareFlagsForKeyCode:(uint16_t)keyCode NS_SWIFT_NAME(hardwareFlags(forKeyCode:));
- (void)close;
@end

/** A pasteboard: the Mac's clipboard (name nil), or a private named one. */
@interface LHPasteboard : NSObject
- (instancetype)initWithName:(nullable NSString *)name NS_DESIGNATED_INITIALIZER;
- (instancetype)init NS_UNAVAILABLE;
/** An image (as PNG) or else text; nil when it holds neither. "mime" is image/png or text/plain. */
- (nullable NSData *)readMime:(NSString *_Nullable *_Nonnull)mime NS_SWIFT_NAME(read(mime:));
/** As read, but nil also for what must not be passed on without anyone asking (concealed, transient, files, Universal Clipboard). */
- (nullable NSData *)readSyncableMime:(NSString *_Nullable *_Nonnull)mime NS_SWIFT_NAME(readSyncable(mime:));
/** Grows with every change; reads no contents, so macOS never asks about it. */
@property(nonatomic, readonly) NSInteger changeCount;
/** Whether macOS lets this process read it without asking each time. */
@property(nonatomic, readonly) BOOL readsSilently;
/** NO for text that is not UTF-8 or an image that does not decode. */
- (BOOL)writeData:(NSData *)data mime:(NSString *)mime currentHostOnly:(BOOL)currentHostOnly;
@end

@interface LHWindows (Point)
/** The frontmost normal window under a global point, as a drop there would find it; nil over the desktop. */
+ (nullable LHWindowInfo *)windowAtPoint:(CGPoint)point NS_SWIFT_NAME(window(at:));
@end

/**
 * Takes the keyboard from macOS while this app is frontmost, so ⌘Tab, ⌘Space and the other system
 * shortcuts reach the focused window as ordinary key events. Needs Input Monitoring and Accessibility.
 */
@interface LHKeyCapture : NSObject
+ (BOOL)hasAccess;
/** Asks for whichever permission is missing. */
+ (void)requestAccess;
/** NO with error set when the tap cannot be created. */
- (BOOL)startWithError:(NSError **)error;
- (void)stop;
@end

NS_ASSUME_NONNULL_END
