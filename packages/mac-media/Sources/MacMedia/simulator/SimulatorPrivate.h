#pragma once

#import <Foundation/Foundation.h>
#include <mach/mach.h>

// Private CoreSimulator / CoreSimDeviceIO selectors (Xcode 27, CoreSimulator 1155). Every object
// behind them may be a ROCKRemoteProxy that raises on any call, so callers wrap them in @try.
// Reference: meta/idb PrivateHeaders (MIT).
@interface NSObject (LobeStreamCoreSimulator)
+ (id)sharedServiceContextForDeveloperDir:(NSString *)developerDir error:(NSError **)error;
- (id)defaultDeviceSetWithError:(NSError **)error;
- (NSArray *)devices;
- (NSUUID *)UDID;
- (id)io;
- (NSArray *)ioPorts;
- (id)descriptor;
- (unsigned short)displayClass;
- (id)screenProperties;
- (unsigned int)screenID;
- (id)framebufferSurface;
- (void)registerScreenCallbacksWithUUID:(NSUUID *)uuid
                          callbackQueue:(dispatch_queue_t)queue
                          frameCallback:(void (^)(void))frameCallback
                surfacesChangedCallback:(void (^)(id framebuffer, id masked))surfacesChangedCallback
              propertiesChangedCallback:(void (^)(id properties))propertiesChangedCallback;
- (void)unregisterScreenCallbacksWithUUID:(NSUUID *)uuid;
- (mach_port_t)lookup:(NSString *)serviceName error:(NSError **)error;
@end
