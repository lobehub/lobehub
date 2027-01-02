#include "Passkey.h"

#include <windows.h>
#include <webauthn.h>

#include <cstdio>
#include <cstring>

namespace device_key {
namespace {

// Loaded at run time: old versions of Windows 10 lack the library.
struct WebAuthn {
  decltype(&WebAuthNGetApiVersionNumber) version = nullptr;
  decltype(&WebAuthNAuthenticatorGetAssertion) getAssertion = nullptr;
  decltype(&WebAuthNFreeAssertion) freeAssertion = nullptr;

  WebAuthn() {
    HMODULE library = LoadLibraryExW(L"webauthn.dll", nullptr, LOAD_LIBRARY_SEARCH_SYSTEM32);
    if (!library) return;
    version = reinterpret_cast<decltype(version)>(
        GetProcAddress(library, "WebAuthNGetApiVersionNumber"));
    getAssertion = reinterpret_cast<decltype(getAssertion)>(
        GetProcAddress(library, "WebAuthNAuthenticatorGetAssertion"));
    freeAssertion =
        reinterpret_cast<decltype(freeAssertion)>(GetProcAddress(library, "WebAuthNFreeAssertion"));
  }
  // The input of the PRF came with version 4. Whether Windows Hello answers it is another matter.
  bool derives() const {
    return version && getAssertion && freeAssertion && version() >= WEBAUTHN_API_VERSION_4;
  }
};

const WebAuthn &Api() {
  static const WebAuthn api;
  return api;
}

// What WebAuthNGetErrorName calls NotAllowedError.
bool IsEnded(HRESULT status) {
  return status == NTE_USER_CANCELLED || status == NTE_NOT_FOUND || status == NTE_DEVICE_NOT_FOUND ||
         status == HRESULT_FROM_WIN32(ERROR_CANCELLED) ||
         status == HRESULT_FROM_WIN32(ERROR_TIMEOUT);
}

BYTE *Data(const Bytes &bytes) { return const_cast<BYTE *>(bytes.data()); }
DWORD Size(const Bytes &bytes) { return static_cast<DWORD>(bytes.size()); }

}  // namespace

Result DeriveFromPasskey(const PasskeyQuery &query) {
  const WebAuthn &api = Api();
  if (!api.derives())
    return Result::Error("UNSUPPORTED", "This version of Windows derives nothing from passkeys");
  HWND window = nullptr;
  if (query.window.size() != sizeof(window)) return Result::Error("FAILED", "There is no window");
  std::memcpy(&window, query.window.data(), sizeof(window));

  std::vector<WEBAUTHN_CREDENTIAL_EX> credentials;
  for (const Bytes &id : query.credentialIds)
    credentials.push_back({WEBAUTHN_CREDENTIAL_EX_CURRENT_VERSION, Size(id), Data(id),
                           WEBAUTHN_CREDENTIAL_TYPE_PUBLIC_KEY, 0});
  std::vector<PWEBAUTHN_CREDENTIAL_EX> pointers;
  for (WEBAUTHN_CREDENTIAL_EX &credential : credentials) pointers.push_back(&credential);
  WEBAUTHN_CREDENTIAL_LIST allowed = {static_cast<DWORD>(pointers.size()), pointers.data()};

  // Windows hashes the input the way browsers do, unless told that it already is.
  WEBAUTHN_HMAC_SECRET_SALT salt = {};
  salt.cbFirst = Size(query.prfInput);
  salt.pbFirst = Data(query.prfInput);
  WEBAUTHN_HMAC_SECRET_SALT_VALUES salts = {};
  salts.pGlobalHmacSalt = &salt;

  WEBAUTHN_AUTHENTICATOR_GET_ASSERTION_OPTIONS options = {};
  options.dwVersion = WEBAUTHN_AUTHENTICATOR_GET_ASSERTION_OPTIONS_VERSION_6;
  options.dwTimeoutMilliseconds = 5 * 60 * 1000;
  // Some passkeys derive another secret when they do not check the person.
  options.dwUserVerificationRequirement = WEBAUTHN_USER_VERIFICATION_REQUIREMENT_REQUIRED;
  options.pAllowCredentialList = &allowed;
  options.pHmacSecretSaltValues = &salts;

  WEBAUTHN_CLIENT_DATA client = {WEBAUTHN_CLIENT_DATA_CURRENT_VERSION, Size(query.clientData),
                                 Data(query.clientData), WEBAUTHN_HASH_ALGORITHM_SHA_256};
  // A domain is ASCII here.
  const std::wstring rpId(query.rpId.begin(), query.rpId.end());
  WEBAUTHN_ASSERTION *assertion = nullptr;
  const HRESULT status = api.getAssertion(window, rpId.c_str(), &client, &options, &assertion);
  if (FAILED(status) || !assertion) {
    char hex[16];
    std::snprintf(hex, sizeof(hex), "0x%08lX", static_cast<unsigned long>(status));
    return Result::Error(IsEnded(status) ? "ENDED" : "FAILED",
                         std::string("Asking for a passkey failed (") + hex + ")");
  }

  Result result = Result::Error("NO_PRF", "The passkey derives nothing");
  if (assertion->dwVersion >= WEBAUTHN_ASSERTION_VERSION_3 && assertion->pHmacSecret &&
      assertion->pHmacSecret->cbFirst == WEBAUTHN_CTAP_ONE_HMAC_SECRET_LENGTH) {
    const BYTE *derived = assertion->pHmacSecret->pbFirst;
    const BYTE *id = assertion->Credential.pbId;
    Bytes data(derived, derived + assertion->pHmacSecret->cbFirst);
    data.insert(data.end(), id, id + assertion->Credential.cbId);
    result = Result::Ok(std::move(data));
  }
  api.freeAssertion(assertion);
  return result;
}

}  // namespace device_key
