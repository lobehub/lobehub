#import "LHVideoStream.h"

#include "KeyCapture.h"
#include <memory>

#import "Cursor.h"
#import "DisplayInput.h"
#import "OpusEncoder.h"
#import "Pasteboard.h"
#import "ScreenLock.h"
#import "DisplaySource.h"
#import "ProcessTapSource.h"
#import "SimulatorHID.h"
#import "SimulatorSource.h"
#import "VideoEncoder.h"
#import "WindowList.h"

using namespace lobestream;

static NSError *MakeError(const std::string &message) {
  return [NSError errorWithDomain:@"LobeHubMacMedia"
                             code:1
                         userInfo:@{NSLocalizedDescriptionKey : [NSString stringWithUTF8String:message.c_str()]}];
}

static NSData *ToData(const std::vector<uint8_t> &bytes) { return [NSData dataWithBytes:bytes.data() length:bytes.size()]; }

@interface LHEncodedFrame ()
- (instancetype)initWithFrame:(EncodedFrame &&)frame;
@end

@implementation LHEncodedFrame
- (instancetype)initWithFrame:(EncodedFrame &&)frame {
  if ((self = [super init])) {
    _data = ToData(frame.data);
    NSMutableArray<NSData *> *sets = [NSMutableArray arrayWithCapacity:frame.paramSets.size()];
    for (const auto &set : frame.paramSets) [sets addObject:ToData(set)];
    _paramSets = sets;
    _key = frame.key;
    _captureUs = frame.captureUs;
    _encodedUs = frame.encodedUs;
    _width = frame.width;
    _height = frame.height;
  }
  return self;
}
@end

static constexpr int kAudioBitrate = 64'000;

@implementation LHVideoStream {
  std::unique_ptr<FrameSource> _source;
  std::atomic<int> _inputs;
  std::unique_ptr<VideoEncoder> _encoder;
  // Declared after _source: the source is stopped (no more PCM) before the encoder goes.
  std::unique_ptr<OpusEncoder> _audioEncoder;
  BOOL _closed;
}

- (nullable instancetype)initWithWidth:(NSInteger)width
                                height:(NSInteger)height
                              windowId:(uint32_t)windowId
                                 codec:(LHVideoCodec)codec
                               bitrate:(NSInteger)bitrate
                               onFrame:(void (^)(LHEncodedFrame *))onFrame
                               onEvent:(void (^)(NSDictionary<NSString *, id> *))onEvent
                               onAudio:(void (^)(NSData *, double))onAudio
                        onWindowPixels:(BOOL (^)(CVPixelBufferRef, CVPixelBufferRef, double))onWindowPixels
                                 error:(NSError **)error {
  if (!(self = [super init])) return nil;
  if (width < 2 || height < 2) {
    if (error) *error = MakeError("a stream needs a width and height of at least 2");
    return nil;
  }
  EncoderConfig config;
  config.codec = codec == LHVideoCodecHEVC ? Codec::HEVC : Codec::H264;
  config.bitrate = (int)bitrate;
  void (^frameHandler)(LHEncodedFrame *) = [onFrame copy];
  void (^eventHandler)(NSDictionary *) = [onEvent copy];
  _encoder = std::make_unique<VideoEncoder>(config, [frameHandler](EncodedFrame &&frame) {
    frameHandler([[LHEncodedFrame alloc] initWithFrame:std::move(frame)]);
  });
  auto display = std::make_unique<DisplaySource>((int)width, (int)height, windowId);
  DisplaySource *displaySource = display.get();
  BOOL (^split)(CVPixelBufferRef, CVPixelBufferRef, double) = [onWindowPixels copy];
  displaySource->SetWindowAlpha(windowId && split);
  _source = std::move(display);
  std::string message;
  if (onAudio) {
    void (^audioHandler)(NSData *, double) = [onAudio copy];
    _audioEncoder = std::make_unique<OpusEncoder>(kAudioBitrate, [audioHandler](EncodedAudio &&packet) {
      audioHandler([NSData dataWithBytes:packet.data.data() length:packet.data.size()], packet.captureUs);
    });
    if (!_audioEncoder->Init(&message)) {
      if (error) *error = MakeError(message);
      return nil;
    }
    OpusEncoder *audioEncoder = _audioEncoder.get();
    displaySource->SetAudioHandler([audioEncoder](const float *pcm, size_t frames, double captureUs) {
      audioEncoder->Push(pcm, frames, captureUs);
    });
  }
  VideoEncoder *encoder = _encoder.get();
  bool started = _source->Start(
      [encoder, split, inputs = &_inputs](CVPixelBufferRef pixels, double captureUs) {
        inputs->fetch_add(1, std::memory_order_relaxed);
        // ScreenCaptureKit owns pixels and Refresh may reuse it. Never unpremultiply in place.
        CVPixelBufferRef opaque = nullptr;
        if (split) {
          NSDictionary *attrs = @{(id)kCVPixelBufferIOSurfacePropertiesKey : @{}};
          CVPixelBufferCreate(nullptr, CVPixelBufferGetWidth(pixels), CVPixelBufferGetHeight(pixels),
                              kCVPixelFormatType_32BGRA, (__bridge CFDictionaryRef)attrs, &opaque);
          if (opaque) CVBufferPropagateAttachments(pixels, opaque);
        }
        encoder->Encode(opaque && split(pixels, opaque, captureUs) ? opaque : pixels, captureUs);
        if (opaque) CVPixelBufferRelease(opaque);
      },
      [eventHandler](NSDictionary *event) { eventHandler(event); }, &message);
  if (!started) {
    [self close];
    if (error) *error = MakeError(message);
    return nil;
  }
  return self;
}

- (nullable instancetype)initWithSimulator:(NSString *)udid
                              developerDir:(NSString *)developerDir
                                     codec:(LHVideoCodec)codec
                                   bitrate:(NSInteger)bitrate
                                   onFrame:(void (^)(LHEncodedFrame *))onFrame
                                   onEvent:(void (^)(NSDictionary<NSString *, id> *))onEvent
                                     error:(NSError **)error {
  if (!(self = [super init])) return nil;
  std::string message;
  _source.reset(SimulatorSource::Open(udid.UTF8String, developerDir.UTF8String, &message));
  if (!_source) {
    if (error) *error = MakeError(message);
    return nil;
  }
  EncoderConfig config;
  config.codec = codec == LHVideoCodecHEVC ? Codec::HEVC : Codec::H264;
  config.bitrate = (int)bitrate;
  void (^frameHandler)(LHEncodedFrame *) = [onFrame copy];
  void (^eventHandler)(NSDictionary *) = [onEvent copy];
  _encoder = std::make_unique<VideoEncoder>(config, [frameHandler](EncodedFrame &&frame) {
    frameHandler([[LHEncodedFrame alloc] initWithFrame:std::move(frame)]);
  });
  VideoEncoder *encoder = _encoder.get();
  bool started = _source->Start(
      [encoder, inputs = &_inputs](CVPixelBufferRef pixels, double captureUs) {
        inputs->fetch_add(1, std::memory_order_relaxed);
        encoder->Encode(pixels, captureUs);
      },
      [eventHandler](NSDictionary *event) { eventHandler(event); }, &message);
  if (!started) {
    [self close];
    if (error) *error = MakeError(message);
    return nil;
  }
  return self;
}

- (void)dealloc { [self close]; }

- (void)resizeWindowToWidth:(NSInteger)width height:(NSInteger)height completion:(void (^)(BOOL))completion {
  auto *display = dynamic_cast<DisplaySource *>(_source.get());
  if (_closed || !display) {
    completion(NO);
    return;
  }
  display->ResizeWindow((int)width, (int)height, ^(bool ok) { completion(ok); });
}

- (void)requestKeyframe {
  if (_closed) return;
  _encoder->RequestKeyframe();
  _source->Refresh();
}

- (void)refreshEncoder {
  if (_closed) return;
  _encoder->RequestRestart();
  _source->Refresh();
}

- (void)setBitrate:(NSInteger)bitsPerSecond {
  if (!_closed) _encoder->SetBitrate((int)bitsPerSecond);
}

- (NSInteger)encoderInputs { return _inputs.load(std::memory_order_relaxed); }
- (NSInteger)encoderOutputErrors { return _encoder ? _encoder->outputErrors() : 0; }
- (NSInteger)encoderDropped { return _encoder ? _encoder->droppedFrames() : 0; }
- (NSInteger)audioPackets { return _audioEncoder ? _audioEncoder->packets() : 0; }

- (void)close {
  if (_closed) return;
  _closed = YES;
  if (_source) _source->Stop();    // no more Encode() calls after this
  if (_encoder) _encoder->Close();  // flushes; no more frames after this
}
@end

@implementation LHSimulatorInput {
  std::unique_ptr<SimulatorHID> _hid;
}

- (nullable instancetype)initWithUdid:(NSString *)udid
                         developerDir:(NSString *)developerDir
                              onEvent:(void (^)(NSDictionary<NSString *, id> *))onEvent
                                error:(NSError **)error {
  if (!(self = [super init])) return nil;
  void (^eventHandler)(NSDictionary *) = [onEvent copy];
  std::string message;
  _hid.reset(SimulatorHID::Open(udid.UTF8String, developerDir.UTF8String,
                                [eventHandler](NSDictionary *event) { eventHandler(event); }, &message));
  if (!_hid) {
    if (error) *error = MakeError(message);
    return nil;
  }
  return self;
}

- (void)dealloc { [self close]; }

- (void)touchPhase:(NSInteger)phase points:(NSArray<NSValue *> *)points screenId:(uint32_t)screenId {
  if (!_hid) return;
  std::vector<TouchPoint> list;
  for (NSValue *value in points) {
    CGPoint point = value.pointValue;
    list.push_back({point.x, point.y});
  }
  _hid->Touch(phase == 0 ? TouchPhase::Down : phase == 1 ? TouchPhase::Move : TouchPhase::Up, list, screenId);
}

- (void)buttonUsage:(uint16_t)usage down:(BOOL)down {
  if (_hid) _hid->Button(0x0C, usage, down ? KeyState::Down : KeyState::Up);
}

- (void)key:(uint16_t)usage down:(BOOL)down {
  if (_hid) _hid->Key(usage, down ? KeyState::Down : KeyState::Up);
}

- (void)hinge:(double)degrees {
  if (_hid) _hid->Hinge(degrees);
}

- (void)close {
  if (!_hid) return;
  _hid->Close();
  _hid.reset();
}
@end

@implementation LHAudioTap {
  std::unique_ptr<ProcessTapSource> _source;
  // Declared after _source: the tap stops (no more PCM) before the encoder goes.
  std::unique_ptr<OpusEncoder> _encoder;
  BOOL _closed;
}

- (nullable instancetype)initWithRootPid:(pid_t)rootPid
                                onPacket:(void (^)(NSData *, double))onPacket
                                 onEvent:(void (^)(NSDictionary<NSString *, id> *))onEvent
                                   error:(NSError **)error {
  if (!(self = [super init])) return nil;
  void (^packetHandler)(NSData *, double) = [onPacket copy];
  void (^eventHandler)(NSDictionary *) = [onEvent copy];
  std::string message;
  _encoder = std::make_unique<OpusEncoder>(kAudioBitrate, [packetHandler](EncodedAudio &&packet) {
    packetHandler([NSData dataWithBytes:packet.data.data() length:packet.data.size()], packet.captureUs);
  });
  if (!_encoder->Init(&message)) {
    if (error) *error = MakeError(message);
    return nil;
  }
  _source = std::make_unique<ProcessTapSource>(rootPid);
  OpusEncoder *encoder = _encoder.get();
  bool started = _source->Start(
      [encoder](const float *pcm, size_t frames, double captureUs) { encoder->Push(pcm, frames, captureUs); },
      [eventHandler](NSDictionary *event) { eventHandler(event); }, &message);
  if (!started) {
    [self close];
    if (error) *error = MakeError(message);
    return nil;
  }
  return self;
}

- (void)dealloc { [self close]; }

- (void)close {
  if (_closed) return;
  _closed = YES;
  if (_source) _source->Stop();
}
@end

@implementation LHDisplayInput {
  std::unique_ptr<DisplayInput> _input;
}
+ (BOOL)hasAccessibilityAccess { return DisplayInput::HasAccessibilityAccess(); }
+ (BOOL)requestAccessibilityAccess { return DisplayInput::RequestAccessibilityAccess(); }
- (instancetype)initWithGlobalPoints:(BOOL)global {
  if ((self = [super init])) {
    _input = std::make_unique<DisplayInput>();
    if (global) _input->UseGlobalPoints();
  }
  return self;
}
- (void)dealloc { [self close]; }
- (void)moveToX:(double)x y:(double)y { if (_input) _input->MouseMove(x, y); }
- (void)button:(NSInteger)button down:(BOOL)down x:(double)x y:(double)y {
  if (!_input) return;
  MouseButton which = button == 1 ? MouseButton::Right : button == 2 ? MouseButton::Middle : MouseButton::Left;
  _input->MouseButtonEvent(which, down, x, y);
}
- (void)wheelDx:(double)dx
            dy:(double)dy
             x:(double)x
             y:(double)y
         phase:(LHInputPhase)phase
      momentum:(LHMomentumPhase)momentum {
  if (_input) _input->Wheel(dx, dy, x, y, (InputPhase)phase, (MomentumPhase)momentum);
}
- (void)gesture:(LHGestureKind)kind
          phase:(LHInputPhase)phase
          value:(double)value
         swipeX:(double)swipeX
         swipeY:(double)swipeY
              x:(double)x
              y:(double)y {
  if (_input) _input->Gesture((GestureKind)kind, (InputPhase)phase, value, swipeX, swipeY, x, y);
}
+ (CGEventRef)scrollEventDx:(double)dx dy:(double)dy phase:(LHInputPhase)phase momentum:(LHMomentumPhase)momentum {
  return DisplayInput::MakeScroll(nullptr, dx, dy, (InputPhase)phase, (MomentumPhase)momentum);
}
+ (CGEventRef)gestureEvent:(LHGestureKind)kind
                     phase:(LHInputPhase)phase
                     value:(double)value
                    swipeX:(double)swipeX
                    swipeY:(double)swipeY {
  return DisplayInput::MakeGesture(nullptr, (GestureKind)kind, (InputPhase)phase, value, swipeX, swipeY);
}
- (void)key:(uint16_t)keyCode down:(BOOL)down { if (_input) _input->Key(keyCode, down); }
+ (uint64_t)hardwareFlagsForKeyCode:(uint16_t)keyCode { return DisplayInput::HardwareFlags(keyCode); }
- (void)close {
  if (!_input) return;
  _input->Close();
  _input.reset();
}
@end

@implementation LHCursorShape
+ (nullable LHCursorShape *)currentKnowing:(nullable NSString *)knownHash {
  CursorShape shape;
  if (!ReadCurrentCursor(knownHash ? std::string(knownHash.UTF8String) : std::string(), &shape)) return nil;
  LHCursorShape *out = [[LHCursorShape alloc] init];
  out->_shapeHash = [NSString stringWithUTF8String:shape.hash.c_str()] ?: @"";
  out->_hotX = shape.hotX;
  out->_hotY = shape.hotY;
  out->_width = shape.width;
  out->_height = shape.height;
  out->_png = [NSData dataWithBytes:shape.png.data() length:shape.png.size()];
  return out;
}
@end

@implementation LHScreenLock
+ (BOOL)isLocked { return IsScreenLocked(); }
+ (BOOL)isDisplayAsleep { return CGDisplayIsAsleep(CGMainDisplayID()); }
+ (void)declareUserActivity { DeclareUserActivity(); }
+ (void)typeText:(NSString *)text { TypeText(std::string(text.UTF8String ?: "")); }
+ (void)tapKey:(uint16_t)keyCode { TapKey(keyCode); }
+ (void)lock { LockScreen(); }
@end

@implementation LHDisplay
+ (CGRect)mainFrame {
  DisplayInfo info = MainDisplayInfo();
  return CGRectMake(info.x, info.y, info.width, info.height);
}
+ (CGSize)mainPixels {
  DisplayInfo info = MainDisplayInfo();
  return CGSizeMake(info.pixelWidth, info.pixelHeight);
}
+ (BOOL)hasScreenRecordingAccess { return HasScreenRecordingAccess(); }
+ (BOOL)requestScreenRecordingAccess { return RequestScreenRecordingAccess(); }
@end

@interface LHWindowInfo ()
- (instancetype)initWithInfo:(const WindowInfo &)info;
@end

@implementation LHWindowInfo
- (instancetype)initWithInfo:(const WindowInfo &)info {
  if ((self = [super init])) {
    _windowId = info.id;
    _pid = info.pid;
    _app = [NSString stringWithUTF8String:info.app.c_str()] ?: @"";
    _bundleId = [NSString stringWithUTF8String:info.bundleId.c_str()] ?: @"";
    _title = [NSString stringWithUTF8String:info.title.c_str()] ?: @"";
    _frame = info.frame;
    _layer = info.layer;
  }
  return self;
}
@end

@implementation LHWindowObserver {
  std::unique_ptr<WindowObserver> _observer;
}
- (instancetype)initWithPid:(pid_t)pid onChange:(void (^)(void))onChange {
  if ((self = [super init])) _observer = std::make_unique<WindowObserver>(pid, onChange);
  return self;
}
- (BOOL)started { return _observer && _observer->Started(); }
- (void)stop { if (_observer) _observer->Stop(); }
- (void)dealloc { [self stop]; }
@end

@implementation LHWindows
+ (NSArray<LHWindowInfo *> *)listWithError:(NSError **)error {
  std::string message;
  std::vector<WindowInfo> windows = ListWindows(&message);
  if (!message.empty()) {
    if (error) *error = MakeError(message);
    return nil;
  }
  NSMutableArray<LHWindowInfo *> *out = [NSMutableArray arrayWithCapacity:windows.size()];
  for (const auto &window : windows) [out addObject:[[LHWindowInfo alloc] initWithInfo:window]];
  return out;
}

+ (BOOL)frameOfWindow:(uint32_t)windowId frame:(CGRect *)frame title:(NSString **)title {
  std::optional<std::string> found;
  CGRect rect = CGRectZero;
  if (!WindowFrame(windowId, &rect, &found)) return NO;
  if (frame) *frame = rect;
  if (title) *title = found ? [NSString stringWithUTF8String:found->c_str()] : nil;
  return YES;
}

+ (BOOL)focusWindow:(uint32_t)windowId { return FocusWindow(windowId); }
+ (NSArray<LHWindowInfo *> *)windowsOfProcesses:(NSArray<NSNumber *> *)pids {
  std::vector<int> list;
  for (NSNumber *pid in pids) list.push_back(pid.intValue);
  NSMutableArray<LHWindowInfo *> *out = [NSMutableArray array];
  for (const WindowInfo &info : WindowsOfProcesses(list)) [out addObject:[[LHWindowInfo alloc] initWithInfo:info]];
  return out;
}
+ (pid_t)ownerOfWindow:(uint32_t)windowId { return WindowOwner(windowId); }
+ (BOOL)setFrameOfWindow:(uint32_t)windowId frame:(CGRect)frame { return SetWindowFrame(windowId, frame); }
+ (BOOL)performAction:(NSInteger)action onWindow:(uint32_t)windowId {
  if (action < 0 || action > 2) return NO;
  return PerformWindowAction(windowId, (WindowAction)action);
}
+ (BOOL)buttonsOfWindow:(uint32_t)windowId frame:(CGRect *)frame {
  return WindowButtonsFrame(windowId, frame);
}
@end

@implementation LHPasteboard {
  std::string _name;
}
- (instancetype)initWithName:(nullable NSString *)name {
  if ((self = [super init])) _name = name ? std::string(name.UTF8String) : std::string();
  return self;
}
static NSData *ReadWith(bool (*reader)(const std::string &, PasteboardContent *), const std::string &name, NSString **mime) {
  PasteboardContent content;
  if (!reader(name, &content)) return nil;
  *mime = [NSString stringWithUTF8String:content.mime.c_str()];
  return [NSData dataWithBytes:content.data.data() length:content.data.size()];
}
- (nullable NSData *)readMime:(NSString **)mime { return ReadWith(ReadPasteboard, _name, mime); }
- (nullable NSData *)readSyncableMime:(NSString **)mime { return ReadWith(ReadSyncablePasteboard, _name, mime); }
- (NSInteger)changeCount { return PasteboardChangeCount(_name); }
- (BOOL)readsSilently { return PasteboardReadsSilently(_name); }
- (BOOL)writeData:(NSData *)data mime:(NSString *)mime currentHostOnly:(BOOL)currentHostOnly {
  return WritePasteboard(_name, std::string(mime.UTF8String), (const uint8_t *)data.bytes, data.length, currentHostOnly);
}
@end

@implementation LHWindows (Point)
+ (nullable LHWindowInfo *)windowAtPoint:(CGPoint)point {
  WindowInfo info;
  if (!WindowAtPoint(point, &info)) return nil;
  return [[LHWindowInfo alloc] initWithInfo:info];
}
@end


@implementation LHKeyCapture {
  std::unique_ptr<lobestream::KeyCapture> _capture;
}

+ (BOOL)hasAccess {
  return lobestream::KeyCapture::HasListenAccess() && lobestream::KeyCapture::HasPostAccess();
}

+ (void)requestAccess {
  lobestream::KeyCapture::RequestAccess();
}

- (BOOL)startWithError:(NSError **)error {
  if (_capture) return YES;
  auto capture = std::make_unique<lobestream::KeyCapture>();
  std::string message;
  if (!capture->Start(&message)) {
    if (error) {
      *error = [NSError errorWithDomain:@"LHKeyCapture" code:1
                               userInfo:@{NSLocalizedDescriptionKey: [NSString stringWithUTF8String:message.c_str()]}];
    }
    return NO;
  }
  _capture = std::move(capture);
  return YES;
}

- (void)stop {
  if (_capture) _capture->Stop();
  _capture.reset();
}

- (void)dealloc {
  [self stop];
}

@end
