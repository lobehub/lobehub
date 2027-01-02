#include "DeviceKey.h"

#import <CommonCrypto/CommonDigest.h>
#import <Foundation/Foundation.h>
#import <Security/Security.h>

// Keys live in the data protection keychain, in the access group LobeHub and Lobot are both signed
// for, so either app can use the key the other made. P-256 keys are `kSecClassKey` items. An ML-DSA
// or ML-KEM key is a generic password with the block that PostQuantum.swift explains. The one-time secret identity in
// the same group is a generic password of another service and is never touched here.

extern "C" void *lobehub_ml_dsa_create(void **publicKey, void **error);
extern "C" void *lobehub_ml_dsa_sign(const void *block, long blockLength, const void *message,
                                     long messageLength, void **error);

extern "C" void *lobehub_ml_kem_create(void **publicKey, void **error);
extern "C" void *lobehub_ml_kem_decapsulate(const void *block, long blockLength,
                                            const void *ciphertext, long ciphertextLength,
                                            void **error);

namespace device_key {
namespace {

NSString *const kGroupSuffix = @".com.lobehub.device-secret";
NSString *const kTagPrefix = @"com.lobehub.device-key.";
NSString *const kBlockService = @"com.lobehub.device-key";
const char *const kMLDSA = "secure-enclave-ml-dsa";
const char *const kMLKEM = "secure-enclave-ml-kem";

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
  // CryptoKit counts its errors from 0, so they must not be read as an OSStatus.
  const bool system = ![details.domain hasPrefix:@"CryptoKit"];
  Result result = system ? FromStatus(action, details.code)
                         : Result::Error("FAILED", std::string(action) + " failed (" +
                                                       std::to_string(details.code) + ")");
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

NSMutableDictionary *BlockQuery(const std::string &keyId, NSString *group) {
  return [@{
    (__bridge id)kSecClass : (__bridge id)kSecClassGenericPassword,
    (__bridge id)kSecUseDataProtectionKeychain : @YES,
    (__bridge id)kSecAttrAccessGroup : group,
    (__bridge id)kSecAttrService : kBlockService,
    (__bridge id)kSecAttrAccount : @(keyId.c_str()),
  } mutableCopy];
}

// Nothing from PostQuantum.swift: an error, or none when this Mac has no such keys.
Result NoBlock(const char *action, void *error) {
  if (error != NULL) return FromError(action, (CFErrorRef)error);
  return Result::Error("UNSUPPORTED", "This Mac has no post-quantum keys in a Secure Enclave");
}

Result CreateBlock(void *(*create)(void **, void **), const std::string &keyId, NSString *group) {
  void *publicKey = NULL;
  void *error = NULL;
  void *created = create(&publicKey, &error);
  if (created == NULL) return NoBlock("Creating the key", error);
  NSData *block = (__bridge_transfer NSData *)created;
  NSData *key = (__bridge_transfer NSData *)publicKey;

  NSMutableDictionary *item = BlockQuery(keyId, group);
  item[(__bridge id)kSecAttrLabel] = @"LobeHub device key";
  item[(__bridge id)kSecAttrAccessible] =
      (__bridge id)kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly;
  item[(__bridge id)kSecValueData] = block;
  OSStatus status = SecItemAdd((__bridge CFDictionaryRef)item, NULL);
  if (status != errSecSuccess) return FromStatus("Keeping the key", status);
  return Result::Ok(ToBytes((__bridge CFDataRef)key));
}

// Signs or decapsulates with the key in the block.
Result UseBlock(const char *action,
                void *(*use)(const void *, long, const void *, long, void **),
                const std::string &keyId, NSString *group, const Bytes &input) {
  NSMutableDictionary *query = BlockQuery(keyId, group);
  query[(__bridge id)kSecReturnData] = @YES;
  query[(__bridge id)kSecMatchLimit] = (__bridge id)kSecMatchLimitOne;
  CFTypeRef found = NULL;
  OSStatus status = SecItemCopyMatching((__bridge CFDictionaryRef)query, &found);
  if (status == errSecSuccess && found == NULL) status = errSecItemNotFound;
  if (status != errSecSuccess) return FromStatus("Reading the key", status);

  NSData *block = (__bridge_transfer NSData *)found;
  void *error = NULL;
  void *output = use(block.bytes, block.length, input.data(), input.size(), &error);
  if (output == NULL) return NoBlock(action, error);
  NSData *bytes = (__bridge_transfer NSData *)output;
  return Result::Ok(ToBytes((__bridge CFDataRef)bytes));
}

// The caller releases `key`.
OSStatus FindKey(const std::string &keyId, NSString *group, SecKeyRef *key) {
  NSMutableDictionary *query = Query(keyId, group);
  query[(__bridge id)kSecReturnRef] = @YES;
  query[(__bridge id)kSecMatchLimit] = (__bridge id)kSecMatchLimitOne;
  CFTypeRef found = NULL;
  OSStatus status = SecItemCopyMatching((__bridge CFDictionaryRef)query, &found);
  if (status == errSecSuccess && found == NULL) status = errSecItemNotFound;
  *key = (SecKeyRef)found;
  return status;
}

}  // namespace

Result CreateKey(const std::string &backend, const std::string &keyId) {
  @autoreleasepool {
    const bool enclave = backend == "secure-enclave";
    if (!enclave && backend != kMLDSA && backend != "keychain") return Result::Unsupported();
    NSString *group = AccessGroup();
    if (group == nil) return NotEntitled();
    if (backend == kMLDSA) return CreateBlock(lobehub_ml_dsa_create, keyId, group);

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

Result SignDigest(const std::string &backend, const std::string &keyId, const Bytes &digest) {
  @autoreleasepool {
    NSString *group = AccessGroup();
    if (group == nil) return NotEntitled();
    if (backend == kMLDSA) return UseBlock("Signing", lobehub_ml_dsa_sign, keyId, group, digest);
    SecKeyRef key = NULL;
    OSStatus status = FindKey(keyId, group, &key);
    if (status != errSecSuccess) return FromStatus("Reading the key", status);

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

// The Security framework's P-256 keys both sign and agree on secrets; each one here does only one.
Result CreateAgreementKey(const std::string &backend, const std::string &keyId) {
  if (backend != kMLKEM) return backend == kMLDSA ? Result::Unsupported() : CreateKey(backend, keyId);
  @autoreleasepool {
    NSString *group = AccessGroup();
    if (group == nil) return NotEntitled();
    return CreateBlock(lobehub_ml_kem_create, keyId, group);
  }
}

Result Agree(const std::string &backend, const std::string &keyId, const Bytes &peer) {
  @autoreleasepool {
    NSString *group = AccessGroup();
    if (group == nil) return NotEntitled();
    if (backend == kMLKEM)
      return UseBlock("Decapsulating", lobehub_ml_kem_decapsulate, keyId, group, peer);

    CFErrorRef error = NULL;
    NSDictionary *attributes = @{
      (__bridge id)kSecAttrKeyType : (__bridge id)kSecAttrKeyTypeECSECPrimeRandom,
      (__bridge id)kSecAttrKeyClass : (__bridge id)kSecAttrKeyClassPublic,
    };
    NSData *point = [NSData dataWithBytes:peer.data() length:peer.size()];
    SecKeyRef other = SecKeyCreateWithData((__bridge CFDataRef)point,
                                           (__bridge CFDictionaryRef)attributes, &error);
    if (other == NULL) return FromError("Reading the other key", error);
    SecKeyRef key = NULL;
    OSStatus status = FindKey(keyId, group, &key);
    if (status != errSecSuccess) {
      CFRelease(other);
      return FromStatus("Reading the key", status);
    }
    CFDataRef secret =
        SecKeyCopyKeyExchangeResult(key, kSecKeyAlgorithmECDHKeyExchangeStandard, other,
                                    (__bridge CFDictionaryRef) @{}, &error);
    CFRelease(key);
    CFRelease(other);
    if (secret == NULL) return FromError("Agreeing on a secret", error);
    Bytes digest(CC_SHA256_DIGEST_LENGTH);
    CC_SHA256(CFDataGetBytePtr(secret), static_cast<CC_LONG>(CFDataGetLength(secret)),
              digest.data());
    CFRelease(secret);
    return Result::Ok(std::move(digest));
  }
}

Result DeleteKey(const std::string &backend, const std::string &keyId) {
  @autoreleasepool {
    NSString *group = AccessGroup();
    if (group == nil) return NotEntitled();
    const bool block = backend == kMLDSA || backend == kMLKEM;
    NSDictionary *query = block ? BlockQuery(keyId, group) : Query(keyId, group);
    OSStatus status = SecItemDelete((__bridge CFDictionaryRef)query);
    return status == errSecSuccess ? Result::Ok() : FromStatus("Deleting the key", status);
  }
}

Result ReadSecret(const std::string &) { return Result::Unsupported(); }
Result WriteSecret(const std::string &, const std::string &) { return Result::Unsupported(); }
Result DeleteSecret(const std::string &) { return Result::Unsupported(); }

}  // namespace device_key
