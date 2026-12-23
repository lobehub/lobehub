#import "SimulatorSource.h"

#import <IOSurface/IOSurface.h>
#include <dlfcn.h>
#include <objc/message.h>

#include <algorithm>

#import "SimulatorPrivate.h"
#import "VideoEncoder.h"

namespace lobestream {

namespace {

// Calls `selector` returning an object, catching the ObjC exceptions the ROCK remote proxies raise.
id SafeObject(id target, SEL selector) {
  if (!target || ![target respondsToSelector:selector]) return nil;
  @try {
    return ((id(*)(id, SEL))objc_msgSend)(target, selector);
  } @catch (NSException *) {
    return nil;
  }
}

std::vector<id> FindMainScreens(id device) {
  std::vector<id> screens;
  NSArray *ports = nil;
  @try {
    ports = [[device io] ioPorts];
  } @catch (NSException *) {
    return screens;
  }
  for (id port in ports) {
    id descriptor = SafeObject(port, @selector(descriptor));
    if (!descriptor || ![descriptor respondsToSelector:@selector(framebufferSurface)]) continue;
    if (![descriptor respondsToSelector:@selector(registerScreenCallbacksWithUUID:
                                                                    callbackQueue:frameCallback:surfacesChangedCallback:
                                                                        propertiesChangedCallback:)])
      continue;
    id state = SafeObject(descriptor, @selector(state));
    @try {
      if (state && [state respondsToSelector:@selector(displayClass)] && [state displayClass] == 0)
        screens.push_back(descriptor);
    } @catch (NSException *) {
    }
  }
  return screens;
}

uint32_t ScreenId(id screen) {
  id properties = SafeObject(screen, @selector(screenProperties));
  @try {
    if ([properties respondsToSelector:@selector(screenID)]) return [properties screenID];
  } @catch (NSException *) {
  }
  return 0;
}

constexpr int64_t kLitCheckDelayNs = 60 * NSEC_PER_MSEC;
constexpr size_t kLitSamples = 24;
constexpr uint8_t kLitLevel = 12;

bool IsLit(IOSurfaceRef surface) {
  if (!surface || IOSurfaceGetBytesPerElement(surface) != 4) return false;
  if (IOSurfaceLock(surface, kIOSurfaceLockReadOnly, nullptr) != kIOReturnSuccess) return false;
  const auto *base = (const uint8_t *)IOSurfaceGetBaseAddress(surface);
  size_t stride = IOSurfaceGetBytesPerRow(surface);
  size_t width = IOSurfaceGetWidth(surface);
  size_t height = IOSurfaceGetHeight(surface);
  bool lit = false;
  for (size_t row = 0; base && row < kLitSamples && !lit; row++) {
    const uint8_t *line = base + (row * 2 + 1) * height / (kLitSamples * 2) * stride;
    for (size_t column = 0; column < kLitSamples && !lit; column++) {
      const uint8_t *pixel = line + (column * 2 + 1) * width / (kLitSamples * 2) * 4;
      lit = pixel[0] > kLitLevel || pixel[1] > kLitLevel || pixel[2] > kLitLevel;
    }
  }
  IOSurfaceUnlock(surface, kIOSurfaceLockReadOnly, nullptr);
  return lit;
}

}  // namespace

id LoadSimulatorDevice(const std::string &udid, const std::string &developerDir, std::string *error) {
  static void *handle = dlopen("/Library/Developer/PrivateFrameworks/CoreSimulator.framework/CoreSimulator", RTLD_NOW);
  if (!handle) {
    *error = "CoreSimulator.framework is not installed (Xcode required)";
    return nil;
  }
  Class contextClass = NSClassFromString(@"SimServiceContext");
  if (![contextClass respondsToSelector:@selector(sharedServiceContextForDeveloperDir:error:)]) {
    *error = "Unsupported CoreSimulator: SimServiceContext is missing";
    return nil;
  }
  @try {
    NSError *nsError = nil;
    id context = [contextClass sharedServiceContextForDeveloperDir:@(developerDir.c_str()) error:&nsError];
    id set = [context defaultDeviceSetWithError:&nsError];
    if (!set) {
      *error = std::string("Cannot open the default device set: ") +
               (nsError ? nsError.localizedDescription.UTF8String : "unknown error");
      return nil;
    }
    NSString *wanted = @(udid.c_str());
    for (id device in [set devices]) {
      if ([[[device UDID] UUIDString] caseInsensitiveCompare:wanted] == NSOrderedSame) return device;
    }
  } @catch (NSException *exception) {
    *error = std::string("CoreSimulator raised: ") + exception.reason.UTF8String;
    return nil;
  }
  *error = "No Simulator with UDID " + udid;
  return nil;
}

SimulatorSource::SimulatorSource(id device, std::vector<Panel> panels) : device_(device), panels_(std::move(panels)) {
  queue_ = dispatch_queue_create("com.lobehub.stream.simulator-frames",
                                 dispatch_queue_attr_make_with_qos_class(DISPATCH_QUEUE_SERIAL,
                                                                         QOS_CLASS_USER_INTERACTIVE, 0));
}

SimulatorSource *SimulatorSource::Open(const std::string &udid, const std::string &developerDir, std::string *error) {
  id device = LoadSimulatorDevice(udid, developerDir, error);
  if (!device) return nullptr;
  std::vector<Panel> panels;
  for (id screen : FindMainScreens(device)) {
    Panel panel;
    panel.screen = screen;
    panel.screenId = ScreenId(screen);
    panels.push_back(panel);
  }
  if (panels.empty()) {
    *error = "The Simulator has no main display; is it booted?";
    return nullptr;
  }
  // Ports come in any order; the lowest id is the display every device has.
  std::sort(panels.begin(), panels.end(), [](const Panel &a, const Panel &b) { return a.screenId < b.screenId; });
  for (size_t i = 1; i < panels.size(); i++) panels[i].sideways = true;
  return new SimulatorSource(device, std::move(panels));
}

SimulatorSource::~SimulatorSource() { Stop(); }

bool SimulatorSource::Start(FrameHandler onFrame, EventHandler onEvent, std::string *error) {
  onFrame_ = std::move(onFrame);
  onEvent_ = std::move(onEvent);
  running_ = true;

  std::vector<id> initial;
  for (Panel &panel : panels_) initial.push_back(SafeObject(panel.screen, @selector(framebufferSurface)));
  dispatch_sync(queue_, ^{
    for (size_t i = 0; i < panels_.size(); i++) {
      if (IsLit((__bridge IOSurfaceRef)initial[i])) {
        active_ = i;
        break;
      }
    }
    ReportPanel();
    for (size_t i = 0; i < panels_.size(); i++) OnSurface(panels_[i], initial[i]);
  });

  SimulatorSource *self = this;
  for (Panel &entry : panels_) {
    Panel *panel = &entry;
    panel->token = [NSUUID UUID];
    @try {
      [panel->screen registerScreenCallbacksWithUUID:panel->token
          callbackQueue:queue_
          frameCallback:^{
            self->OnFrame(*panel);
          }
          surfacesChangedCallback:^(id framebuffer, id /*masked*/) {
            self->OnSurface(*panel, framebuffer);
          }
          propertiesChangedCallback:^(id /*properties*/){
          }];
    } @catch (NSException *exception) {
      *error = std::string("Registering Simulator screen callbacks raised: ") + exception.reason.UTF8String;
      Stop();
      return false;
    }
  }
  return true;
}

void SimulatorSource::OnSurface(Panel &panel, id surfaceObject) {
  if (!running_) return;
  IOSurfaceRef surface = (__bridge IOSurfaceRef)surfaceObject;
  if (!surface) return;
  if (panel.surface && IOSurfaceGetID(panel.surface) == IOSurfaceGetID(surface)) return;
  if (panel.pixelBuffer) CVPixelBufferRelease(panel.pixelBuffer);
  if (panel.surface) CFRelease(panel.surface);
  panel.pixelBuffer = nullptr;
  panel.surface = (IOSurfaceRef)CFRetain(surface);
  panel.hasSeed = false;
  CVReturn wrapped = CVPixelBufferCreateWithIOSurface(kCFAllocatorDefault, panel.surface, nullptr, &panel.pixelBuffer);
  if (wrapped != kCVReturnSuccess) panel.pixelBuffer = nullptr;
  if (&panel == &panels_[active_]) ReportSurface(panel);
  // A new surface means new pixels even before the next frame callback.
  OnFrame(panel);
}

void SimulatorSource::ReportSurface(const Panel &panel) {
  if (!onEvent_ || !panel.surface) return;
  onEvent_(@{
    @"type" : @"surface",
    @"surfaceId" : @(IOSurfaceGetID(panel.surface)),
    @"width" : @(IOSurfaceGetWidth(panel.surface)),
    @"height" : @(IOSurfaceGetHeight(panel.surface)),
    @"pixelBufferStatus" : @(panel.pixelBuffer ? kCVReturnSuccess : kCVReturnError),
  });
}

void SimulatorSource::ReportPanel() {
  if (!onEvent_ || panels_.size() < 2) return;
  const Panel &panel = panels_[active_];
  onEvent_(@{@"type" : @"panel", @"screenId" : @(panel.screenId), @"sideways" : @(panel.sideways)});
}

void SimulatorSource::OnFrame(Panel &panel) {
  if (!running_ || !panel.pixelBuffer) return;
  if (panels_.size() > 1) ScheduleLitCheck();
  if (&panel != &panels_[active_]) return;
  // The display swaps between buffers; seeds from different surfaces are not comparable, so a frame
  // is new when either the surface or its seed changed.
  uint32_t seed = IOSurfaceGetSeed(panel.surface);
  if (panel.hasSeed && seed == panel.lastSeed) return;
  panel.lastSeed = seed;
  panel.hasSeed = true;
  Deliver(panel);
}

void SimulatorSource::Deliver(Panel &panel) {
  if (!onFrame_ || !panel.pixelBuffer) return;
  double captureUs = NowUs();
  if (!panel.sideways) {
    onFrame_(panel.pixelBuffer, captureUs);
    return;
  }
  CVPixelBufferRef upright = Upright(panel.pixelBuffer);
  if (!upright) return;
  onFrame_(upright, captureUs);
  CVPixelBufferRelease(upright);
}

// After the last frame of a burst: a display being folded away fades out over several.
void SimulatorSource::ScheduleLitCheck() {
  if (litCheckPending_) return;
  litCheckPending_ = true;
  std::shared_ptr<bool> alive = alive_;
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, kLitCheckDelayNs), queue_, ^{
    if (!*alive) return;
    litCheckPending_ = false;
    FollowLitPanel();
  });
}

void SimulatorSource::FollowLitPanel() {
  if (!running_ || IsLit(panels_[active_].surface)) return;
  for (size_t i = 0; i < panels_.size(); i++) {
    if (i == active_ || !IsLit(panels_[i].surface)) continue;
    active_ = i;
    ReportPanel();
    ReportSurface(panels_[i]);
    panels_[i].hasSeed = false;
    OnFrame(panels_[i]);
    return;
  }
}

CVPixelBufferRef SimulatorSource::Upright(CVPixelBufferRef sideways) {
  if (!rotation_) {
    if (VTPixelRotationSessionCreate(kCFAllocatorDefault, &rotation_) != noErr) return nullptr;
    VTSessionSetProperty(rotation_, kVTPixelRotationPropertyKey_Rotation, kVTRotation_CW90);
    NSDictionary *attributes = @{
      (id)kCVPixelBufferPixelFormatTypeKey : @(CVPixelBufferGetPixelFormatType(sideways)),
      (id)kCVPixelBufferWidthKey : @(CVPixelBufferGetHeight(sideways)),
      (id)kCVPixelBufferHeightKey : @(CVPixelBufferGetWidth(sideways)),
      (id)kCVPixelBufferIOSurfacePropertiesKey : @{},
    };
    CVPixelBufferPoolCreate(kCFAllocatorDefault, nullptr, (__bridge CFDictionaryRef)attributes, &rotatedPool_);
  }
  CVPixelBufferRef upright = nullptr;
  if (!rotatedPool_ || CVPixelBufferPoolCreatePixelBuffer(kCFAllocatorDefault, rotatedPool_, &upright) != kCVReturnSuccess)
    return nullptr;
  if (VTPixelRotationSessionRotateImage(rotation_, sideways, upright) != noErr) {
    CVPixelBufferRelease(upright);
    return nullptr;
  }
  return upright;
}

void SimulatorSource::ReleaseRotation() {
  if (rotation_) {
    VTPixelRotationSessionInvalidate(rotation_);
    CFRelease(rotation_);
    rotation_ = nullptr;
  }
  if (rotatedPool_) CVPixelBufferPoolRelease(rotatedPool_);
  rotatedPool_ = nullptr;
}

void SimulatorSource::Refresh() {
  std::shared_ptr<bool> alive = alive_;
  dispatch_async(queue_, ^{
    if (*alive && running_) Deliver(panels_[active_]);
  });
}

void SimulatorSource::Stop() {
  if (!*alive_) return;
  for (Panel &panel : panels_) {
    if (!panel.token) continue;
    @try {
      [panel.screen unregisterScreenCallbacksWithUUID:panel.token];
    } @catch (NSException *) {
    }
    panel.token = nil;
  }
  // Wait for a callback already running on the queue, then drop state there.
  dispatch_sync(queue_, ^{
    *alive_ = false;
    running_ = false;
    for (Panel &panel : panels_) {
      if (panel.pixelBuffer) CVPixelBufferRelease(panel.pixelBuffer);
      if (panel.surface) CFRelease(panel.surface);
      panel.pixelBuffer = nullptr;
      panel.surface = nullptr;
    }
    ReleaseRotation();
  });
  onFrame_ = nullptr;
  onEvent_ = nullptr;
}

}  // namespace lobestream
