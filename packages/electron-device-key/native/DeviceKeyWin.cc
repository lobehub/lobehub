#include "DeviceKey.h"

#include <windows.h>
#include <bcrypt.h>
#include <ncrypt.h>

#include <algorithm>
#include <cstdio>

// Keys are persisted per Windows user by CNG, so every app of that user can open them by name.
// `tpm` is the Platform Crypto Provider, whose keys never leave the chip; `cng` is the software
// provider, whose keys Windows encrypts and, by default, does not export.

namespace device_key {
namespace {

template <typename Handle>
class Scoped {
 public:
  Scoped() = default;
  Scoped(const Scoped &) = delete;
  Scoped &operator=(const Scoped &) = delete;
  ~Scoped() {
    if (handle_) NCryptFreeObject(handle_);
  }
  Handle get() const { return handle_; }
  Handle *out() { return &handle_; }
  void release() { handle_ = 0; }

 private:
  Handle handle_ = 0;
};

Result FromStatus(const char *action, SECURITY_STATUS status) {
  char hex[16];
  std::snprintf(hex, sizeof(hex), "0x%08lX", static_cast<unsigned long>(status));
  const std::string message = std::string(action) + " failed (" + hex + ")";
  switch (status) {
    case NTE_BAD_KEYSET:
    case NTE_NO_KEY:
    case NTE_NOT_FOUND:
      return Result::Error("NOT_FOUND", message);
    default:
      return Result::Error("FAILED", message);
  }
}

std::wstring KeyName(const std::string &keyId) {
  // The id is an ASCII UUID.
  return L"LobeHub.DeviceKey." + std::wstring(keyId.begin(), keyId.end());
}

SECURITY_STATUS OpenProvider(const std::string &backend, NCRYPT_PROV_HANDLE *provider) {
  return NCryptOpenStorageProvider(
      provider, backend == "tpm" ? MS_PLATFORM_CRYPTO_PROVIDER : MS_KEY_STORAGE_PROVIDER, 0);
}

bool IsKnown(const std::string &backend) { return backend == "tpm" || backend == "cng"; }

// BCRYPT_ECCKEY_BLOB { magic, cbKey } followed by X and Y.
constexpr DWORD kCoordinates = 64;
constexpr DWORD kPointBlob = sizeof(BCRYPT_ECCKEY_BLOB) + kCoordinates;

// CNG keys are made for one algorithm: one that signs cannot agree on a secret.
Result Create(const std::string &backend, const std::string &keyId, LPCWSTR algorithm) {
  if (!IsKnown(backend)) return Result::Unsupported();
  Scoped<NCRYPT_PROV_HANDLE> provider;
  SECURITY_STATUS status = OpenProvider(backend, provider.out());
  if (status != ERROR_SUCCESS) return FromStatus("Opening the key store", status);

  Scoped<NCRYPT_KEY_HANDLE> key;
  status = NCryptCreatePersistedKey(provider.get(), key.out(), algorithm,
                                    KeyName(keyId).c_str(), 0, 0);
  if (status != ERROR_SUCCESS) return FromStatus("Creating the key", status);
  status = NCryptFinalizeKey(key.get(), NCRYPT_SILENT_FLAG);
  if (status != ERROR_SUCCESS) return FromStatus("Saving the key", status);

  Bytes blob(kPointBlob);
  DWORD size = 0;
  status = NCryptExportKey(key.get(), 0, BCRYPT_ECCPUBLIC_BLOB, nullptr, blob.data(),
                           static_cast<DWORD>(blob.size()), &size, NCRYPT_SILENT_FLAG);
  if (status != ERROR_SUCCESS) return FromStatus("Exporting the public key", status);
  if (size != blob.size()) return Result::Error("FAILED", "Unexpected public key size");

  Bytes point{0x04};
  point.insert(point.end(), blob.begin() + sizeof(BCRYPT_ECCKEY_BLOB), blob.end());
  return Result::Ok(std::move(point));
}

}  // namespace

Result CreateKey(const std::string &backend, const std::string &keyId) {
  return Create(backend, keyId, NCRYPT_ECDSA_P256_ALGORITHM);
}

Result CreateAgreementKey(const std::string &backend, const std::string &keyId) {
  return Create(backend, keyId, NCRYPT_ECDH_P256_ALGORITHM);
}

Result Agree(const std::string &backend, const std::string &keyId, const Bytes &peer) {
  if (!IsKnown(backend)) return Result::Unsupported();
  if (peer.size() != 1 + kCoordinates || peer[0] != 0x04)
    return Result::Error("FAILED", "Not an uncompressed point");
  Scoped<NCRYPT_PROV_HANDLE> provider;
  SECURITY_STATUS status = OpenProvider(backend, provider.out());
  if (status != ERROR_SUCCESS) return FromStatus("Opening the key store", status);
  Scoped<NCRYPT_KEY_HANDLE> key;
  status = NCryptOpenKey(provider.get(), key.out(), KeyName(keyId).c_str(), 0, NCRYPT_SILENT_FLAG);
  if (status != ERROR_SUCCESS) return FromStatus("Opening the key", status);

  Bytes blob(kPointBlob);
  auto *header = reinterpret_cast<BCRYPT_ECCKEY_BLOB *>(blob.data());
  header->dwMagic = BCRYPT_ECDH_PUBLIC_P256_MAGIC;
  header->cbKey = kCoordinates / 2;
  std::copy(peer.begin() + 1, peer.end(), blob.begin() + sizeof(BCRYPT_ECCKEY_BLOB));
  // The provider of the key has to import the other one too. It checks that it is on the curve.
  Scoped<NCRYPT_KEY_HANDLE> other;
  status = NCryptImportKey(provider.get(), 0, BCRYPT_ECCPUBLIC_BLOB, nullptr, other.out(),
                           blob.data(), static_cast<DWORD>(blob.size()), NCRYPT_SILENT_FLAG);
  if (status != ERROR_SUCCESS) return FromStatus("Reading the other key", status);

  Scoped<NCRYPT_SECRET_HANDLE> secret;
  status = NCryptSecretAgreement(key.get(), other.get(), secret.out(), NCRYPT_SILENT_FLAG);
  if (status != ERROR_SUCCESS) return FromStatus("Agreeing on a secret", status);

  BCryptBuffer hash{sizeof(BCRYPT_SHA256_ALGORITHM), KDF_HASH_ALGORITHM,
                    const_cast<wchar_t *>(BCRYPT_SHA256_ALGORITHM)};
  BCryptBufferDesc parameters{BCRYPTBUFFER_VERSION, 1, &hash};
  Bytes derived(32);
  DWORD size = 0;
  // This call refuses the silent flag; the secret came without a prompt already.
  status = NCryptDeriveKey(secret.get(), BCRYPT_KDF_HASH, &parameters, derived.data(),
                           static_cast<DWORD>(derived.size()), &size, 0);
  if (status != ERROR_SUCCESS) return FromStatus("Deriving the key", status);
  if (size != derived.size()) return Result::Error("FAILED", "Unexpected secret size");
  return Result::Ok(std::move(derived));
}

Result SignDigest(const std::string &backend, const std::string &keyId, const Bytes &digest) {
  if (!IsKnown(backend)) return Result::Unsupported();
  Scoped<NCRYPT_PROV_HANDLE> provider;
  SECURITY_STATUS status = OpenProvider(backend, provider.out());
  if (status != ERROR_SUCCESS) return FromStatus("Opening the key store", status);
  Scoped<NCRYPT_KEY_HANDLE> key;
  status = NCryptOpenKey(provider.get(), key.out(), KeyName(keyId).c_str(), 0, NCRYPT_SILENT_FLAG);
  if (status != ERROR_SUCCESS) return FromStatus("Opening the key", status);

  Bytes signature(64);
  DWORD size = 0;
  status = NCryptSignHash(key.get(), nullptr, const_cast<PBYTE>(digest.data()),
                          static_cast<DWORD>(digest.size()), signature.data(),
                          static_cast<DWORD>(signature.size()), &size, NCRYPT_SILENT_FLAG);
  if (status != ERROR_SUCCESS) return FromStatus("Signing", status);
  signature.resize(size);
  return Result::Ok(std::move(signature));
}

Result DeleteKey(const std::string &backend, const std::string &keyId) {
  if (!IsKnown(backend)) return Result::Unsupported();
  Scoped<NCRYPT_PROV_HANDLE> provider;
  SECURITY_STATUS status = OpenProvider(backend, provider.out());
  if (status != ERROR_SUCCESS) return FromStatus("Opening the key store", status);
  Scoped<NCRYPT_KEY_HANDLE> key;
  status = NCryptOpenKey(provider.get(), key.out(), KeyName(keyId).c_str(), 0, NCRYPT_SILENT_FLAG);
  if (status != ERROR_SUCCESS) return FromStatus("Opening the key", status);
  status = NCryptDeleteKey(key.get(), NCRYPT_SILENT_FLAG);
  if (status != ERROR_SUCCESS) return FromStatus("Deleting the key", status);
  // Deleting also frees the handle.
  key.release();
  return Result::Ok();
}

Result ReadSecret(const std::string &) { return Result::Unsupported(); }
Result WriteSecret(const std::string &, const std::string &) { return Result::Unsupported(); }
Result DeleteSecret(const std::string &) { return Result::Unsupported(); }

}  // namespace device_key
