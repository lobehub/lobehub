#import "LHVideoStream.h"

#import <AppKit/AppKit.h>

// CGVirtualDisplay is private (CoreGraphics), stable since macOS 11 and used by display tools.
@interface CGVirtualDisplayDescriptor : NSObject
@property(retain) dispatch_queue_t queue;
@property(retain) NSString *name;
@property unsigned int maxPixelsHigh;
@property unsigned int maxPixelsWide;
@property CGSize sizeInMillimeters;
@property unsigned int productID;
@property unsigned int vendorID;
@property unsigned int serialNum;
@property(copy) void (^terminationHandler)(id, id);
@end
@interface CGVirtualDisplayMode : NSObject
- (instancetype)initWithWidth:(NSUInteger)width height:(NSUInteger)height refreshRate:(double)rate;
@end
@interface CGVirtualDisplaySettings : NSObject
@property(retain) NSArray *modes;
@property unsigned int hiDPI;
@end
@interface CGVirtualDisplay : NSObject
- (instancetype)initWithDescriptor:(CGVirtualDisplayDescriptor *)descriptor;
@property(readonly) CGDirectDisplayID displayID;
- (BOOL)applySettings:(CGVirtualDisplaySettings *)settings;
@end

@implementation LHVirtualDisplay {
  CGVirtualDisplay *_display;
}

- (nullable instancetype)initWithWidth:(NSUInteger)width height:(NSUInteger)height name:(NSString *)name {
  if (!(self = [super init])) return nil;
  Class descriptorClass = NSClassFromString(@"CGVirtualDisplayDescriptor");
  Class displayClass = NSClassFromString(@"CGVirtualDisplay");
  if (!descriptorClass || !displayClass) return nil;
  CGVirtualDisplayDescriptor *descriptor = [descriptorClass new];
  descriptor.queue = dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0);
  descriptor.name = name;
  // Points are half the pixels: a HiDPI display, so windows on it are captured sharp.
  descriptor.maxPixelsWide = (unsigned int)(width * 2);
  descriptor.maxPixelsHigh = (unsigned int)(height * 2);
  descriptor.sizeInMillimeters = CGSizeMake(width * 0.25, height * 0.25);
  descriptor.vendorID = 0x4c48;
  descriptor.productID = 0x5354;
  descriptor.serialNum = (unsigned int)getpid();
  descriptor.terminationHandler = ^(id a, id b) {};
  _display = [[displayClass alloc] initWithDescriptor:descriptor];
  if (!_display) return nil;
  CGVirtualDisplaySettings *settings = [NSClassFromString(@"CGVirtualDisplaySettings") new];
  settings.hiDPI = 1;
  settings.modes = @[
    [[NSClassFromString(@"CGVirtualDisplayMode") alloc] initWithWidth:width * 2 height:height * 2 refreshRate:60],
    [[NSClassFromString(@"CGVirtualDisplayMode") alloc] initWithWidth:width height:height refreshRate:60],
  ];
  if (![_display applySettings:settings]) {
    _display = nil;
    return nil;
  }
  return self;
}

- (CGDirectDisplayID)displayId { return _display.displayID; }

- (CGRect)bounds { return _display ? CGDisplayBounds(_display.displayID) : CGRectNull; }

- (CGSize)pixels {
  if (!_display) return CGSizeZero;
  CGDisplayModeRef mode = CGDisplayCopyDisplayMode(_display.displayID);
  if (!mode) return CGSizeZero;
  CGSize size = CGSizeMake(CGDisplayModeGetPixelWidth(mode), CGDisplayModeGetPixelHeight(mode));
  CGDisplayModeRelease(mode);
  return size;
}

- (void)close { _display = nil; }

@end
