#include "DeviceKey.h"

#include <dlfcn.h>

#include <cstring>

// Linux has no hardware key here: the software key is kept as a secret in the desktop's keyring
// (GNOME Keyring, KWallet, KeePassXC; anything that serves org.freedesktop.secrets). libsecret is
// loaded at run time, so the app neither needs its headers to build nor the library to start.

namespace device_key {
namespace {

// The parts of the GLib and libsecret ABI used below.
struct GError {
  uint32_t domain;
  int code;
  char *message;
};
struct SecretSchema {
  const char *name;
  int flags;
  struct {
    const char *name;
    int type;
  } attributes[32];
  int reserved;
  void *reserved1[7];
};

constexpr const char *kAttribute = "key-id";
// libsecret's SECRET_COLLECTION_DEFAULT.
constexpr const char *kDefaultCollection = "default";
constexpr int kSecretErrorIsLocked = 2;
constexpr int kIoErrorCancelled = 19;

const SecretSchema *Schema() {
  static const SecretSchema schema = [] {
    SecretSchema value{};
    value.name = "com.lobehub.DeviceKey";
    value.attributes[0] = {kAttribute, 0};
    return value;
  }();
  return &schema;
}

struct Library {
  char *(*lookup)(const SecretSchema *, void *, GError **, ...) = nullptr;
  int (*store)(const SecretSchema *, const char *, const char *, const char *, void *, GError **,
               ...) = nullptr;
  int (*clear)(const SecretSchema *, void *, GError **, ...) = nullptr;
  void *(*search)(const SecretSchema *, int, void *, GError **, ...) = nullptr;
  void (*freePassword)(char *) = nullptr;
  void (*freeError)(GError *) = nullptr;
  void (*freeList)(void *, void (*)(void *)) = nullptr;
  void (*unref)(void *) = nullptr;
  const char *(*domainName)(uint32_t) = nullptr;
  bool loaded = false;
};

const Library &Load() {
  static const Library library = [] {
    Library value;
    void *handle = dlopen("libsecret-1.so.0", RTLD_LAZY | RTLD_LOCAL);
    if (handle == nullptr) return value;
    bool complete = true;
    auto bind = [&](auto &target, const char *name) {
      target = reinterpret_cast<std::remove_reference_t<decltype(target)>>(dlsym(handle, name));
      complete = complete && target != nullptr;
    };
    bind(value.lookup, "secret_password_lookup_sync");
    bind(value.store, "secret_password_store_sync");
    bind(value.clear, "secret_password_clear_sync");
    bind(value.search, "secret_password_search_sync");
    bind(value.freePassword, "secret_password_free");
    bind(value.freeError, "g_error_free");
    bind(value.freeList, "g_list_free_full");
    bind(value.unref, "g_object_unref");
    bind(value.domainName, "g_quark_to_string");
    value.loaded = complete;
    return value;
  }();
  return library;
}

Result NoLibrary() { return Result::Error("UNSUPPORTED", "libsecret is not installed"); }

Result Locked() { return Result::Error("LOCKED", "The keyring is locked"); }

// Takes ownership of `error`.
Result FromError(const Library &library, const char *action, GError *error) {
  const char *name = library.domainName(error->domain);
  const std::string domain = name ? name : "";
  const int code = error->code;
  const std::string message = std::string(action) + " failed (" + domain + " " +
                              std::to_string(code) + "): " + (error->message ? error->message : "");
  library.freeError(error);

  if ((domain == "secret-error" && code == kSecretErrorIsLocked) ||
      (domain == "g-io-error-quark" && code == kIoErrorCancelled))
    return Result::Error("LOCKED", message);
  // No session bus, or nothing on it that serves org.freedesktop.secrets.
  if (domain == "g-io-error-quark" || domain == "g-dbus-error-quark" ||
      domain == "g-exec-error-quark")
    return Result::Error("UNSUPPORTED", message);
  return Result::Error("FAILED", message);
}

// An item can be found without unlocking it, and then it is locked, not gone.
Result StillStored(const Library &library, const std::string &keyId, Result gone) {
  GError *error = nullptr;
  void *items = library.search(Schema(), 0, nullptr, &error, kAttribute, keyId.c_str(), nullptr);
  if (error) return FromError(library, "Searching the keyring", error);
  if (!items) return gone;
  library.freeList(items, library.unref);
  return Locked();
}

}  // namespace

Result ReadSecret(const std::string &keyId) {
  const Library &library = Load();
  if (!library.loaded) return NoLibrary();
  GError *error = nullptr;
  char *secret =
      library.lookup(Schema(), nullptr, &error, kAttribute, keyId.c_str(), nullptr);
  if (error) return FromError(library, "Reading the keyring", error);
  if (secret) {
    Result result = Result::Ok(Bytes(secret, secret + std::strlen(secret)));
    library.freePassword(secret);
    return result;
  }
  // A dismissed unlock prompt also ends with no secret and no error.
  return StillStored(library, keyId, Result::Error("NOT_FOUND", "The key is not in the keyring"));
}

Result WriteSecret(const std::string &keyId, const std::string &secret) {
  const Library &library = Load();
  if (!library.loaded) return NoLibrary();
  GError *error = nullptr;
  const int stored = library.store(Schema(), kDefaultCollection, "LobeHub device key",
                                   secret.c_str(), nullptr, &error, kAttribute, keyId.c_str(),
                                   nullptr);
  if (error) return FromError(library, "Writing to the keyring", error);
  return stored ? Result::Ok() : Locked();
}

Result DeleteSecret(const std::string &keyId) {
  const Library &library = Load();
  if (!library.loaded) return NoLibrary();
  GError *error = nullptr;
  const int removed =
      library.clear(Schema(), nullptr, &error, kAttribute, keyId.c_str(), nullptr);
  if (error) return FromError(library, "Deleting from the keyring", error);
  if (removed) return Result::Ok();
  // Only unlocked items are deleted, and a locked one is no error: look whether it is still there.
  return StillStored(library, keyId, Result::Ok());
}

Result CreateKey(const std::string &, const std::string &) { return Result::Unsupported(); }
Result SignDigest(const std::string &, const std::string &, const Bytes &) {
  return Result::Unsupported();
}
Result CreateAgreementKey(const std::string &, const std::string &) {
  return Result::Unsupported();
}
Result Agree(const std::string &, const std::string &, const Bytes &) {
  return Result::Unsupported();
}
Result DeleteKey(const std::string &, const std::string &) { return Result::Unsupported(); }

}  // namespace device_key
