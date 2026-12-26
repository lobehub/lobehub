#pragma once

#import <Foundation/Foundation.h>
#import <xpc/xpc.h>

#include <atomic>
#include <functional>
#include <string>
#include <vector>

namespace lobestream {

id LoadSimulatorDevice(const std::string &udid, const std::string &developerDir, std::string *error);

enum class TouchPhase { Down, Move, Up };
enum class KeyState { Down, Up };

struct TouchPoint {
  double x;  // 0..1 from the left edge of the unrotated screen
  double y;  // 0..1 from the top edge
};

// Injects input into a booted Simulator through the guest's `dtuhidd` digitizer service (Xcode 27+,
// CoreSimulator 1155.4+): plain XPC dictionaries over a sim2host connection looked up on the
// SimDevice. No window, no focus, no TCC permission. Protocol reference: meta/idb
// FBSimulatorControl/HID (MIT).
//
// All sends run in order on one serial queue. Connecting probes `dtuhidd` with a barrier (it is
// demand-launched and may still be throttled right after boot) and retries before reporting failure.
class SimulatorHID {
 public:
  using EventHandler = std::function<void(NSDictionary *event)>;

  static SimulatorHID *Open(const std::string &udid, const std::string &developerDir, EventHandler onEvent,
                            std::string *error);
  ~SimulatorHID();

  // `screenId` picks a foldable's display; 0 is the main one of any device.
  void Touch(TouchPhase phase, std::vector<TouchPoint> points, uint32_t screenId);
  // Opens or closes a foldable, from 0 (closed) to 180 degrees (flat).
  void Hinge(double degrees);
  // usagePage/usageCode from the HID consumer page (0x0C), e.g. Menu 0x40 for Home.
  void Button(uint16_t usagePage, uint16_t usageCode, KeyState state);
  // USB HID keyboard usage (page 0x07).
  void Key(uint16_t usage, KeyState state);
  void Close();

 private:
  SimulatorHID(id device, EventHandler onEvent);
  void ConnectWithRetry();
  bool ConnectOnce(std::string *error);
  void Send(NSString *messageType, xpc_object_t payload);
  xpc_object_t Envelope(NSString *messageType, xpc_object_t payload, bool barrier);

  id device_;
  EventHandler onEvent_;
  dispatch_queue_t queue_;
  xpc_connection_t connection_ = nullptr;
  bool ready_ = false;
  std::atomic<bool> closed_{false};
};

}  // namespace lobestream
