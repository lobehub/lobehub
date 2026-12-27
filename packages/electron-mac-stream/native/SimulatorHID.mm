#import "SimulatorHID.h"

#include <IOKit/IOCFSerialize.h>
#include <dlfcn.h>
#include <mach/mach.h>
#import <xpc/xpc.h>

#import "SimulatorPrivate.h"

namespace lobestream {

namespace {

NSString *const kDigitizerService = @"com.apple.coredevice.feature.remote.hid.digitizer";
constexpr int kLivenessAttempts = 5;
constexpr int64_t kLivenessTimeoutNs = 4 * NSEC_PER_SEC;
constexpr useconds_t kLivenessBackoffUs = 4 * 1000 * 1000;
// Time for the daemon to open its device after first answering (idb DTUHIDTiming.replyTail).
constexpr useconds_t kReplyTailUs = 200 * 1000;

// dtuhidd decodes HIDButtonState 1-based.
constexpr uint64_t kStateDown = 1;
constexpr uint64_t kStateUp = 2;

using EndpointFromPort = xpc_object_t (*)(mach_port_t, uint64_t, uint64_t);
using ConnectionFromEndpoint = xpc_connection_t (*)(xpc_object_t);
using EnableSim2Host = void (*)(xpc_connection_t);

xpc_object_t Point(TouchPoint point) {
  xpc_object_t dict = xpc_dictionary_create(nullptr, nullptr, 0);
  xpc_dictionary_set_double(dict, "x", point.x);
  xpc_dictionary_set_double(dict, "y", point.y);
  return dict;
}

}  // namespace

SimulatorHID::SimulatorHID(id device, EventHandler onEvent) : device_(device), onEvent_(std::move(onEvent)) {
  queue_ = dispatch_queue_create("com.lobehub.stream.simulator-hid",
                                 dispatch_queue_attr_make_with_qos_class(DISPATCH_QUEUE_SERIAL,
                                                                         QOS_CLASS_USER_INTERACTIVE, 0));
}

SimulatorHID *SimulatorHID::Open(const std::string &udid, const std::string &developerDir, EventHandler onEvent,
                                 std::string *error) {
  id device = LoadSimulatorDevice(udid, developerDir, error);
  if (!device) return nullptr;
  if (![device respondsToSelector:@selector(lookup:error:)]) {
    *error = "Unsupported CoreSimulator: SimDevice cannot look up guest services";
    return nullptr;
  }
  auto *hid = new SimulatorHID(device, std::move(onEvent));
  dispatch_async(hid->queue_, ^{
    hid->ConnectWithRetry();
  });
  return hid;
}

SimulatorHID::~SimulatorHID() { Close(); }

void SimulatorHID::ConnectWithRetry() {
  std::string error;
  for (int attempt = 1; attempt <= kLivenessAttempts && !closed_; attempt++) {
    if (ConnectOnce(&error)) {
      ready_ = true;
      if (onEvent_) onEvent_(@{@"type" : @"hid-ready"});
      return;
    }
    // Back off in short steps so Close() never waits out the whole interval.
    for (useconds_t waited = 0; attempt < kLivenessAttempts && waited < kLivenessBackoffUs && !closed_;
         waited += 100'000)
      usleep(100'000);
  }
  if (onEvent_ && !closed_) onEvent_(@{@"type" : @"hid-error", @"message" : @(error.c_str())});
}

bool SimulatorHID::ConnectOnce(std::string *error) {
  static void *self = dlopen(nullptr, RTLD_NOW);
  auto endpointFromPort = (EndpointFromPort)dlsym(self, "xpc_endpoint_create_mach_port_4sim");
  auto connectionFromEndpoint = (ConnectionFromEndpoint)dlsym(self, "xpc_connection_create_from_endpoint");
  auto enableSim2Host = (EnableSim2Host)dlsym(self, "xpc_connection_enable_sim2host_4sim");
  if (!endpointFromPort || !connectionFromEndpoint || !enableSim2Host) {
    *error = "libxpc simulator symbols are unavailable";
    return false;
  }

  mach_port_t port = MACH_PORT_NULL;
  @try {
    NSError *nsError = nil;
    port = [device_ lookup:kDigitizerService error:&nsError];
    if (port == MACH_PORT_NULL) {
      *error = std::string("dtuhidd lookup failed: ") +
               (nsError ? nsError.localizedDescription.UTF8String : "service not vended (is the Simulator booted?)");
      return false;
    }
  } @catch (NSException *exception) {
    *error = std::string("dtuhidd lookup raised: ") + exception.reason.UTF8String;
    return false;
  }

  xpc_object_t endpoint = endpointFromPort(port, 0, 0);
  xpc_connection_t connection = endpoint ? connectionFromEndpoint(endpoint) : nullptr;
  if (!connection) {
    *error = "could not create an XPC connection to dtuhidd";
    return false;
  }
  enableSim2Host(connection);
  xpc_connection_set_target_queue(connection, dispatch_get_global_queue(QOS_CLASS_USER_INTERACTIVE, 0));
  xpc_connection_set_event_handler(connection, ^(xpc_object_t) {
    // Errors (interrupted / invalid) surface on the next send or liveness probe.
  });
  xpc_connection_resume(connection);
  connection_ = connection;

  // A barrier carrying usage 0 ("no event") so dtuhidd answers without the guest seeing a key.
  xpc_object_t payload = xpc_dictionary_create(nullptr, nullptr, 0);
  xpc_dictionary_set_uint64(payload, "usageCode", 0);
  xpc_dictionary_set_uint64(payload, "state", kStateUp);
  xpc_object_t probe = Envelope(@"IndigoKeyboardButtonEvent", payload, true);

  dispatch_semaphore_t answered = dispatch_semaphore_create(0);
  __block bool alive = false;
  xpc_connection_send_message_with_reply(connection, probe, dispatch_get_global_queue(QOS_CLASS_USER_INTERACTIVE, 0),
                                         ^(xpc_object_t reply) {
                                           alive = xpc_get_type(reply) == XPC_TYPE_DICTIONARY;
                                           dispatch_semaphore_signal(answered);
                                         });
  bool replied = dispatch_semaphore_wait(answered, dispatch_time(DISPATCH_TIME_NOW, kLivenessTimeoutNs)) == 0;
  if (!replied || !alive) {
    xpc_connection_cancel(connection);
    connection_ = nullptr;
    *error = replied ? "dtuhidd refused the liveness probe" : "dtuhidd did not answer within 4s";
    return false;
  }
  usleep(kReplyTailUs);
  return true;
}

xpc_object_t SimulatorHID::Envelope(NSString *messageType, xpc_object_t payload, bool barrier) {
  xpc_object_t message = xpc_dictionary_create(nullptr, nullptr, 0);
  xpc_dictionary_set_string(message, "messageType", messageType.UTF8String);
  xpc_dictionary_set_bool(message, "isBarrier", barrier);
  xpc_dictionary_set_string(message, "featureIdentifier", kDigitizerService.UTF8String);
  xpc_dictionary_set_value(message, "payload", payload);
  return message;
}

void SimulatorHID::Send(NSString *messageType, xpc_object_t payload) {
  if (!ready_ || closed_ || !connection_) return;
  xpc_connection_send_message(connection_, Envelope(messageType, payload, false));
}

void SimulatorHID::Touch(TouchPhase phase, std::vector<TouchPoint> points, uint32_t screenId) {
  if (points.empty()) return;
  dispatch_async(queue_, ^{
    xpc_object_t payload = xpc_dictionary_create(nullptr, nullptr, 0);
    xpc_dictionary_set_value(payload, "pointOne", Point(points[0]));
    if (points.size() > 1) xpc_dictionary_set_value(payload, "pointTwo", Point(points[1]));
    // IndigoDigitizerEvent eventType: start 0, position 1, end 2.
    uint64_t eventType = phase == TouchPhase::Down ? 0 : phase == TouchPhase::Move ? 1 : 2;
    xpc_dictionary_set_uint64(payload, "eventType", eventType);
    xpc_dictionary_set_uint64(payload, "edge", 0);
    xpc_dictionary_set_uint64(payload, "target", screenId);
    Send(@"IndigoDigitizerEvent", payload);
  });
}

// The event Xcode's Device Hub sends for its hinge slider (Xcode 27.2): the guest ignores one whose
// provider or source differ.
void SimulatorHID::Hinge(double degrees) {
  dispatch_async(queue_, ^{
    NSDictionary *event = @{
      @"provider" : @"com.apple.Virtualization.VirtualMachines",
      @"source" : @"hinge-slider-control",
      @"type" : @"range",
      @"value" : @(degrees),
    };
    NSData *data = CFBridgingRelease(IOCFSerialize((__bridge CFTypeRef)event, kIOCFSerializeToBinary));
    if (!data) return;
    xpc_object_t payload = xpc_dictionary_create(nullptr, nullptr, 0);
    xpc_dictionary_set_uint64(payload, "usagePage", 0xff61);
    xpc_dictionary_set_uint64(payload, "usage", 0x5b);
    xpc_dictionary_set_uint64(payload, "version", 0);
    xpc_dictionary_set_data(payload, "data", data.bytes, data.length);
    Send(@"IndigoVendorDefinedEvent", payload);
  });
}

void SimulatorHID::Button(uint16_t usagePage, uint16_t usageCode, KeyState state) {
  dispatch_async(queue_, ^{
    xpc_object_t payload = xpc_dictionary_create(nullptr, nullptr, 0);
    xpc_dictionary_set_uint64(payload, "usagePage", usagePage);
    xpc_dictionary_set_uint64(payload, "usageCode", usageCode);
    xpc_dictionary_set_uint64(payload, "state", state == KeyState::Down ? kStateDown : kStateUp);
    Send(@"IndigoButtonEvent", payload);
  });
}

void SimulatorHID::Key(uint16_t usage, KeyState state) {
  dispatch_async(queue_, ^{
    xpc_object_t payload = xpc_dictionary_create(nullptr, nullptr, 0);
    xpc_dictionary_set_uint64(payload, "usageCode", usage);
    xpc_dictionary_set_uint64(payload, "state", state == KeyState::Down ? kStateDown : kStateUp);
    Send(@"IndigoKeyboardButtonEvent", payload);
  });
}

void SimulatorHID::Close() {
  if (closed_) return;
  closed_ = true;  // stops a connect retry loop between attempts
  dispatch_sync(queue_, ^{
    if (connection_) xpc_connection_cancel(connection_);
    connection_ = nullptr;
    ready_ = false;
  });
  onEvent_ = nullptr;
}

}  // namespace lobestream
