#import <CoreGraphics/CoreGraphics.h>
#import <Foundation/Foundation.h>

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
                                 error:(NSError **)error NS_DESIGNATED_INITIALIZER;
- (instancetype)init NS_UNAVAILABLE;

/** The next frame is a keyframe; a still screen hands its last frame over again to become it. */
- (void)requestKeyframe;
- (void)setBitrate:(NSInteger)bitsPerSecond;
/** Stops capture and drains the encoder; no callback runs after it returns. */
- (void)close;

@property(nonatomic, readonly) NSInteger encoderDropped;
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
@end

@interface LHWindows : NSObject
/** Front to back; empty with an error when they cannot be listed (no Screen Recording). */
+ (NSArray<LHWindowInfo *> *)listWithError:(NSError **)error;
/** Where the window is now; NO once it is gone. */
+ (BOOL)frameOfWindow:(uint32_t)windowId frame:(CGRect *)frame title:(NSString *_Nullable *_Nullable)title;
/** Brings the window and its app to the front. Needs Accessibility. */
+ (BOOL)focusWindow:(uint32_t)windowId;
@end

NS_ASSUME_NONNULL_END
