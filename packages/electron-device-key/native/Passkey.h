#pragma once

#include "DeviceKey.h"

namespace device_key {

struct PasskeyQuery {
  // What `getNativeWindowHandle` returns. Windows puts its prompt above it.
  Bytes window;
  // The domain the passkeys belong to.
  std::string rpId;
  std::vector<Bytes> credentialIds;
  // JSON as in WebAuthn. Nobody checks the signature over it.
  Bytes clientData;
  Bytes prfInput;
};

// Has one of the passkeys derive a secret with the PRF extension of WebAuthn: the same one a browser
// gets for the same input. Returns its 32 bytes, followed by the ID of the passkey. Other errors than
// the keys have: ENDED, when the person dismissed the prompt or has none of the passkeys here, and
// NO_PRF, when the passkey cannot derive.
Result DeriveFromPasskey(const PasskeyQuery &query);

}  // namespace device_key
