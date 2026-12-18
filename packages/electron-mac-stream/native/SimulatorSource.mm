#import "SimulatorSource.h"

#import <IOSurface/IOSurface.h>
#include <dlfcn.h>
#include <objc/message.h>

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

id FindMainScreen(id device) {
  NSArray *ports = nil;
  @try {
    ports = [[device io] ioPorts];
  } @catch (NSException *) {
    return nil;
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
      if (state && [state respondsToSelector:@selector(displayClass)] && [state displayClass] == 0) return descriptor;
    } @catch (NSException *) {
    }
  }
  return nil;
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

SimulatorSource::SimulatorSource(id device, id screen) : device_(device), screen_(screen) {
  queue_ = dispatch_queue_create("com.lobehub.stream.simulator-frames",
                                 dispatch_queue_attr_make_with_qos_class(DISPATCH_QUEUE_SERIAL,
                                                                         QOS_CLASS_USER_INTERACTIVE, 0));
}

SimulatorSource *SimulatorSource::Open(const std::string &udid, const std::string &developerDir, std::string *error) {
  id device = LoadSimulatorDevice(udid, developerDir, error);
  if (!device) return nullptr;
  id screen = FindMainScreen(device);
  if (!screen) {
    *error = "The Simulator has no main display; is it booted?";
    return nullptr;
  }
  return new SimulatorSource(device, screen);
}

SimulatorSource::~SimulatorSource() { Stop(); }

bool SimulatorSource::Start(FrameHandler onFrame, EventHandler onEvent, std::string *error) {
  onFrame_ = std::move(onFrame);
  onEvent_ = std::move(onEvent);
  token_ = [NSUUID UUID];
  running_ = true;

  id initial = SafeObject(screen_, @selector(framebufferSurface));
  dispatch_sync(queue_, ^{
    OnSurface(initial);
  });

  SimulatorSource *self = this;
  @try {
    [screen_ registerScreenCallbacksWithUUID:token_
        callbackQueue:queue_
        frameCallback:^{
          self->OnFrame();
        }
        surfacesChangedCallback:^(id framebuffer, id /*masked*/) {
          self->OnSurface(framebuffer);
        }
        propertiesChangedCallback:^(id /*properties*/){
        }];
  } @catch (NSException *exception) {
    running_ = false;
    *error = std::string("Registering Simulator screen callbacks raised: ") + exception.reason.UTF8String;
    return false;
  }
  return true;
}

void SimulatorSource::OnSurface(id surfaceObject) {
  if (!running_) return;
  IOSurfaceRef surface = (__bridge IOSurfaceRef)surfaceObject;
  if (!surface) return;
  if (surface_ && IOSurfaceGetID(surface_) == IOSurfaceGetID(surface)) return;
  if (pixelBuffer_) CVPixelBufferRelease(pixelBuffer_);
  if (surface_) CFRelease(surface_);
  pixelBuffer_ = nullptr;
  surface_ = (IOSurfaceRef)CFRetain(surface);
  hasSeed_ = false;
  CVReturn wrapped = CVPixelBufferCreateWithIOSurface(kCFAllocatorDefault, surface_, nullptr, &pixelBuffer_);
  if (wrapped != kCVReturnSuccess) pixelBuffer_ = nullptr;
  if (onEvent_) {
    onEvent_(@{
      @"type" : @"surface",
      @"surfaceId" : @(IOSurfaceGetID(surface_)),
      @"width" : @(IOSurfaceGetWidth(surface_)),
      @"height" : @(IOSurfaceGetHeight(surface_)),
      @"pixelBufferStatus" : @(wrapped),
    });
  }
  // A new surface means new pixels even before the next frame callback.
  OnFrame();
}

void SimulatorSource::OnFrame() {
  if (!running_ || !pixelBuffer_) return;
  // The display swaps between buffers; seeds from different surfaces are not comparable, so a frame
  // is new when either the surface or its seed changed.
  uint32_t seed = IOSurfaceGetSeed(surface_);
  if (hasSeed_ && seed == lastSeed_) return;
  lastSeed_ = seed;
  hasSeed_ = true;
  if (onFrame_) onFrame_(pixelBuffer_, NowUs());
}

void SimulatorSource::Refresh() {
  dispatch_async(queue_, ^{
    if (running_ && pixelBuffer_ && onFrame_) onFrame_(pixelBuffer_, NowUs());
  });
}

void SimulatorSource::Stop() {
  if (!token_) return;
  @try {
    [screen_ unregisterScreenCallbacksWithUUID:token_];
  } @catch (NSException *) {
  }
  token_ = nil;
  // Wait for a callback already running on the queue, then drop state there.
  dispatch_sync(queue_, ^{
    running_ = false;
    if (pixelBuffer_) CVPixelBufferRelease(pixelBuffer_);
    if (surface_) CFRelease(surface_);
    pixelBuffer_ = nullptr;
    surface_ = nullptr;
  });
  onFrame_ = nullptr;
  onEvent_ = nullptr;
}

}  // namespace lobestream
