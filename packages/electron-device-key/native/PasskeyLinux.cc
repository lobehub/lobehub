#include "Passkey.h"

namespace device_key {

// Linux has no service for passkeys that apps can count on.
Result DeriveFromPasskey(const PasskeyQuery &) { return Result::Unsupported(); }

}  // namespace device_key
