#include "DeviceKey.h"

#import <Foundation/Foundation.h>
#import <Security/Security.h>

// Keys live in the data protection keychain, in the access group LobeHub and Lobot are both signed
// for, so either app can use the key the other made. They are `kSecClassKey` items: the one-time
// secret identity in the same group is a generic password and is never touched here.

namespace device_key {
namespace {

NSString *const kGroupSuffix = @".com.lobehub.device-secret";
NSString *const kTagPrefix = @"com.lobehub.device-key.";

// The team prefix comes from this app's own signature, as in electron-mac-keychain.
NSString *AccessGroup() {
  SecTaskRef task = SecTaskCreateFromSelf(kCFAllocatorDefault);
  if (task == NULL) return nil;
  id groups = (__bridge_transfer id)SecTaskCopyValueForEntitlement(
      task, CFSTR("keychain-access-groups"), NULL);
  CFRelease(task);
  if (![groups isKindOfClass:[NSArray class]]) return nil;
  for (id group in (NSArray *)groups) {
    if ([group isKindOfClass:[NSString class]] && [group hasSuffix:kGroupSuffix]) return group;
  }
  return nil;
}

Result NotEntitled() {
  return Result::Error("NOT_ENTITLED", "This build is not signed for the shared keychain group");
}

Result FromStatus(const char *action, long status) {
  std::string message = std::string(action) + " failed (OSStatus " + std::to_string(status) + ")";
  switch (status) {
    case errSecItemNotFound:
      return Result::Error("NOT_FOUND", message);
    case errSecMissingEntitlement:
      return Result::Error("NOT_ENTITLED", message);
    case errSecInteractionNotAllowed:
    case errSecUserCanceled:
      return Result::Error("LOCKED", message);
    default:
      return Result::Error("FAILED", message);
  }
}

// Takes ownership of `error`.
Result FromError(const char *action, CFErrorRef error) {
  if (error == NULL) return Result::Error("FAILED", std::string(action) + " failed");
  NSError *details = (__bridge_transfer NSError *)error;
  Result result = FromStatus(action, details.code);
  result.message += ": " + std::string(details.domain.UTF8String);
  return result;
}

Bytes ToBytes(CFDataRef data) {
  const UInt8 *start = CFDataGetBytePtr(data);
  return Bytes(start, start + CFDataGetLength(data));
}

NSData *Tag(const std::string &keyId) {
  return [[kTagPrefix stringByAppendingString:@(keyId.c_str())]
      dataUsingEncoding:NSUTF8StringEncoding];
}

NSMutableDictionary *Query(const std::string &keyId, NSString *group) {
  return [@{
    (__bridge id)kSecClass : (__bridge id)kSecClassKey,
    (__bridge id)kSecUseDataProtectionKeychain : @YES,
    (__bridge id)kSecAttrAccessGroup : group,
    (__bridge id)kSecAttrApplicationTag : Tag(keyId),
    (__bridge id)kSecAttrKeyType : (__bridge id)kSecAttrKeyTypeECSECPrimeRandom,
  } mutableCopy];
}

}  // namespace

Result CreateKey(const std::string &backend, const std::string &keyId) {
  @autoreleasepool {
    const bool enclave = backend == "secure-enclave";
    if (!enclave && backend != "keychain") return Result::Unsupported();
    NSString *group = AccessGroup();
    if (group == nil) return NotEntitled();

    NSMutableDictionary *privateAttributes = [@{
      (__bridge id)kSecAttrIsPermanent : @YES,
      (__bridge id)kSecAttrApplicationTag : Tag(keyId),
      (__bridge id)kSecAttrAccessGroup : group,
      (__bridge id)kSecAttrLabel : @"LobeHub device key",
    } mutableCopy];
    NSMutableDictionary *attributes = [@{
      (__bridge id)kSecAttrKeyType : (__bridge id)kSecAttrKeyTypeECSECPrimeRandom,
      (__bridge id)kSecAttrKeySizeInBits : @256,
      (__bridge id)kSecUseDataProtectionKeychain : @YES,
    } mutableCopy];

    // After first unlock: the device must be able to sign in the background with a locked screen.
    if (enclave) {
      CFErrorRef error = NULL;
      SecAccessControlRef access = SecAccessControlCreateWithFlags(
          kCFAllocatorDefault, kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
          kSecAccessControlPrivateKeyUsage, &error);
      if (access == NULL) return FromError("Creating the access control", error);
      privateAttributes[(__bridge id)kSecAttrAccessControl] = (__bridge_transfer id)access;
      attributes[(__bridge id)kSecAttrTokenID] = (__bridge id)kSecAttrTokenIDSecureEnclave;
    } else {
      privateAttributes[(__bridge id)kSecAttrAccessible] =
          (__bridge id)kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly;
    }
    attributes[(__bridge id)kSecPrivateKeyAttrs] = privateAttributes;

    CFErrorRef error = NULL;
    SecKeyRef key = SecKeyCreateRandomKey((__bridge CFDictionaryRef)attributes, &error);
    if (key == NULL) return FromError("Creating the key", error);
    SecKeyRef publicKey = SecKeyCopyPublicKey(key);
    CFRelease(key);
    if (publicKey == NULL) return Result::Error("FAILED", "The key has no public key");
    CFDataRef point = SecKeyCopyExternalRepresentation(publicKey, &error);
    CFRelease(publicKey);
    if (point == NULL) return FromError("Exporting the public key", error);
    Result result = Result::Ok(ToBytes(point));
    CFRelease(point);
    return result;
  }
}

Result SignDigest(const std::string &, const std::string &keyId, const Bytes &digest) {
  @autoreleasepool {
    NSString *group = AccessGroup();
    if (group == nil) return NotEntitled();
    NSMutableDictionary *query = Query(keyId, group);
    query[(__bridge id)kSecReturnRef] = @YES;
    query[(__bridge id)kSecMatchLimit] = (__bridge id)kSecMatchLimitOne;
    CFTypeRef found = NULL;
    OSStatus status = SecItemCopyMatching((__bridge CFDictionaryRef)query, &found);
    if (status == errSecSuccess && found == NULL) status = errSecItemNotFound;
    if (status != errSecSuccess) return FromStatus("Reading the key", status);

    SecKeyRef key = (SecKeyRef)found;
    NSData *input = [NSData dataWithBytes:digest.data() length:digest.size()];
    CFErrorRef error = NULL;
    CFDataRef signature =
        SecKeyCreateSignature(key, kSecKeyAlgorithmECDSASignatureDigestX962SHA256,
                              (__bridge CFDataRef)input, &error);
    CFRelease(key);
    if (signature == NULL) return FromError("Signing", error);
    Result result = Result::Ok(ToBytes(signature));
    CFRelease(signature);
    return result;
  }
}

Result DeleteKey(const std::string &, const std::string &keyId) {
  @autoreleasepool {
    NSString *group = AccessGroup();
    if (group == nil) return NotEntitled();
    OSStatus status = SecItemDelete((__bridge CFDictionaryRef)Query(keyId, group));
    return status == errSecSuccess ? Result::Ok() : FromStatus("Deleting the key", status);
  }
}

Result ReadSecret(const std::string &) { return Result::Unsupported(); }
Result WriteSecret(const std::string &, const std::string &) { return Result::Unsupported(); }
Result DeleteSecret(const std::string &) { return Result::Unsupported(); }

}  // namespace device_key
