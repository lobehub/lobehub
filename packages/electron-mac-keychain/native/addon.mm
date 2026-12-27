#include <napi.h>

#import <Foundation/Foundation.h>
#import <Security/Security.h>

// A thin wrapper over the macOS data-protection keychain, scoped to a shared
// keychain access group (`<team>.<group>`). LobeHub and Lobot are signed by the
// same team and both carry that group in `keychain-access-groups`, so an item
// one app writes is readable by the other on the same machine. Only apps the
// system has verified as carrying the group entitlement can reach these items;
// `security`, unsigned tooling and other teams cannot.
//
// The item is a generic password accessible after first unlock, this device
// only (never synced to iCloud, never leaves the machine). Values here are
// small secrets, so every call returns synchronously.

static NSDictionary *BaseQuery(const Napi::CallbackInfo &info) {
  NSString *service = [NSString stringWithUTF8String:info[0].As<Napi::String>().Utf8Value().c_str()];
  NSString *account = [NSString stringWithUTF8String:info[1].As<Napi::String>().Utf8Value().c_str()];
  NSString *group = [NSString stringWithUTF8String:info[2].As<Napi::String>().Utf8Value().c_str()];
  return @{
    (__bridge id)kSecClass : (__bridge id)kSecClassGenericPassword,
    (__bridge id)kSecUseDataProtectionKeychain : @YES,
    (__bridge id)kSecAttrAccessGroup : group,
    (__bridge id)kSecAttrService : service,
    (__bridge id)kSecAttrAccount : account,
  };
}

// accessGroups() -> string[]
// The keychain groups this process is signed for; empty when it is signed for none.
static Napi::Value AccessGroups(const Napi::CallbackInfo &info) {
  Napi::Env env = info.Env();
  Napi::Array groups = Napi::Array::New(env);
  SecTaskRef task = SecTaskCreateFromSelf(kCFAllocatorDefault);
  if (task == NULL) return groups;
  id value = (__bridge_transfer id)SecTaskCopyValueForEntitlement(
      task, CFSTR("keychain-access-groups"), NULL);
  CFRelease(task);
  if (![value isKindOfClass:[NSArray class]]) return groups;
  for (id group in (NSArray *)value) {
    if ([group isKindOfClass:[NSString class]])
      groups.Set(groups.Length(), Napi::String::New(env, [group UTF8String]));
  }
  return groups;
}

// read(service, account, group) -> Buffer | OSStatus (never errSecSuccess)
static Napi::Value Read(const Napi::CallbackInfo &info) {
  Napi::Env env = info.Env();
  NSMutableDictionary *query = [BaseQuery(info) mutableCopy];
  query[(__bridge id)kSecReturnData] = @YES;
  query[(__bridge id)kSecMatchLimit] = (__bridge id)kSecMatchLimitOne;

  CFTypeRef result = NULL;
  OSStatus status = SecItemCopyMatching((__bridge CFDictionaryRef)query, &result);
  if (status == errSecSuccess && result == NULL) status = errSecItemNotFound;
  if (status != errSecSuccess) return Napi::Number::New(env, status);

  NSData *data = (__bridge_transfer NSData *)result;
  return Napi::Buffer<uint8_t>::Copy(env, (const uint8_t *)data.bytes, data.length);
}

// add(service, account, group, data: Buffer) -> OSStatus
// Adds the item only if the group has none yet; never overwrites. Race-safe:
// when two apps add at once the loser gets `errSecDuplicateItem` and both then
// read the one that won, so the identity is created once (see `ensureSeed`).
static Napi::Value Add(const Napi::CallbackInfo &info) {
  Napi::Env env = info.Env();
  Napi::Buffer<uint8_t> buffer = info[3].As<Napi::Buffer<uint8_t>>();
  NSData *value = [NSData dataWithBytes:buffer.Data() length:buffer.Length()];

  NSMutableDictionary *add = [BaseQuery(info) mutableCopy];
  add[(__bridge id)kSecValueData] = value;
  add[(__bridge id)kSecAttrAccessible] = (__bridge id)kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly;

  OSStatus status = SecItemAdd((__bridge CFDictionaryRef)add, NULL);
  return Napi::Number::New(env, status);
}

// write(service, account, group, data: Buffer) -> OSStatus
// Replaces the stored value (identity rotation); adds it when none exists.
static Napi::Value Write(const Napi::CallbackInfo &info) {
  Napi::Env env = info.Env();
  Napi::Buffer<uint8_t> buffer = info[3].As<Napi::Buffer<uint8_t>>();
  NSData *value = [NSData dataWithBytes:buffer.Data() length:buffer.Length()];

  NSMutableDictionary *add = [BaseQuery(info) mutableCopy];
  add[(__bridge id)kSecValueData] = value;
  add[(__bridge id)kSecAttrAccessible] = (__bridge id)kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly;

  OSStatus status = SecItemAdd((__bridge CFDictionaryRef)add, NULL);
  if (status == errSecDuplicateItem) {
    status = SecItemUpdate((__bridge CFDictionaryRef)BaseQuery(info),
                           (__bridge CFDictionaryRef) @{(__bridge id)kSecValueData : value});
  }
  return Napi::Number::New(env, status);
}

// remove(service, account, group) -> OSStatus
static Napi::Value Remove(const Napi::CallbackInfo &info) {
  Napi::Env env = info.Env();
  OSStatus status = SecItemDelete((__bridge CFDictionaryRef)BaseQuery(info));
  return Napi::Number::New(env, status);
}

static Napi::Object Init(Napi::Env env, Napi::Object exports) {
  exports.Set("accessGroups", Napi::Function::New(env, AccessGroups));
  exports.Set("read", Napi::Function::New(env, Read));
  exports.Set("add", Napi::Function::New(env, Add));
  exports.Set("write", Napi::Function::New(env, Write));
  exports.Set("remove", Napi::Function::New(env, Remove));
  return exports;
}

NODE_API_MODULE(lobehub_mac_keychain, Init)
