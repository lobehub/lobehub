#include "Passkey.h"

#import <AppKit/AppKit.h>
#import <AuthenticationServices/AuthenticationServices.h>
#import <CommonCrypto/CommonDigest.h>
#import <Security/Security.h>

using device_key::Bytes;
using device_key::Result;

API_AVAILABLE(macos(15.0))
@interface LobeHubPasskeyPrompt : NSObject <ASAuthorizationControllerDelegate,
                                            ASAuthorizationControllerPresentationContextProviding>
@property(nonatomic, strong) NSWindow *window;
@property(nonatomic, strong) ASAuthorizationController *controller;
@property(nonatomic, strong) dispatch_semaphore_t done;
@property(nonatomic) Result result;
@end

@implementation LobeHubPasskeyPrompt

- (ASPresentationAnchor)presentationAnchorForAuthorizationController:
    (ASAuthorizationController *)controller {
  return self.window;
}

- (void)finish:(Result)result {
  self.result = result;
  self.controller = nil;
  dispatch_semaphore_signal(self.done);
}

- (void)authorizationController:(ASAuthorizationController *)controller
    didCompleteWithAuthorization:(ASAuthorization *)authorization {
  id credential = authorization.credential;
  if (![credential isKindOfClass:[ASAuthorizationPlatformPublicKeyCredentialAssertion class]])
    return [self finish:Result::Error("FAILED", "Not a passkey")];
  ASAuthorizationPlatformPublicKeyCredentialAssertion *assertion = credential;
  NSData *derived = assertion.prf.first;
  if (derived.length != 32)
    return [self finish:Result::Error("NO_PRF", "The passkey derives nothing")];
  NSMutableData *data = [derived mutableCopy];
  [data appendData:assertion.credentialID];
  const uint8_t *bytes = static_cast<const uint8_t *>(data.bytes);
  [self finish:Result::Ok(Bytes(bytes, bytes + data.length))];
}

- (void)authorizationController:(ASAuthorizationController *)controller
           didCompleteWithError:(NSError *)error {
  const bool ended = [error.domain isEqualToString:ASAuthorizationErrorDomain] &&
                     error.code == ASAuthorizationErrorCanceled;
  // Apple's text also says when the domain does not list this app.
  NSString *message = [NSString
      stringWithFormat:@"%@ %ld: %@", error.domain, (long)error.code, error.localizedDescription];
  [self finish:Result::Error(ended ? "ENDED" : "FAILED", message.UTF8String)];
}

@end

namespace device_key {
namespace {

NSData *ToData(const Bytes &bytes) { return [NSData dataWithBytes:bytes.data() length:bytes.size()]; }

// Without this entitlement macOS refuses, and only says so after it was asked.
bool IsAssociated(const std::string &rpId) {
  SecTaskRef task = SecTaskCreateFromSelf(kCFAllocatorDefault);
  if (task == NULL) return false;
  id domains = (__bridge_transfer id)SecTaskCopyValueForEntitlement(
      task, CFSTR("com.apple.developer.associated-domains"), NULL);
  CFRelease(task);
  if (![domains isKindOfClass:[NSArray class]]) return false;
  NSString *wanted = [@"webcredentials:" stringByAppendingString:@(rpId.c_str())];
  for (id domain in (NSArray *)domains) {
    // `?mode=developer` may follow in development.
    if ([domain isKindOfClass:[NSString class]] &&
        [[domain componentsSeparatedByString:@"?"].firstObject isEqualToString:wanted])
      return true;
  }
  return false;
}

API_AVAILABLE(macos(15.0))
ASAuthorizationController *CreateController(const PasskeyQuery &query) {
  auto *provider = [[ASAuthorizationPlatformPublicKeyCredentialProvider alloc]
      initWithRelyingPartyIdentifier:@(query.rpId.c_str())];
  NSMutableData *challenge = [NSMutableData dataWithLength:CC_SHA256_DIGEST_LENGTH];
  CC_SHA256(query.clientData.data(), static_cast<CC_LONG>(query.clientData.size()),
            static_cast<unsigned char *>(challenge.mutableBytes));
  ASAuthorizationPlatformPublicKeyCredentialAssertionRequest *request =
      [provider createCredentialAssertionRequestWithChallenge:challenge];
  NSMutableArray *allowed = [NSMutableArray array];
  for (const Bytes &id : query.credentialIds)
    [allowed addObject:[[ASAuthorizationPlatformPublicKeyCredentialDescriptor alloc]
                           initWithCredentialID:ToData(id)]];
  request.allowedCredentials = allowed;
  // Some passkeys derive another secret when they do not check the person.
  request.userVerificationPreference =
      ASAuthorizationPublicKeyCredentialUserVerificationPreferenceRequired;
  auto *values = [[ASAuthorizationPublicKeyCredentialPRFAssertionInputValues alloc]
      initWithSaltInput1:ToData(query.prfInput)
              saltInput2:nil];
  request.prf = [[ASAuthorizationPublicKeyCredentialPRFAssertionInput alloc]
           initWithInputValues:values
      perCredentialInputValues:nil];
  return [[ASAuthorizationController alloc] initWithAuthorizationRequests:@[ request ]];
}

}  // namespace

Result DeriveFromPasskey(const PasskeyQuery &query) {
  if (@available(macOS 15.0, *)) {
    if (!IsAssociated(query.rpId))
      return Result::Error("NOT_ENTITLED", "This build is not signed for the passkeys of that domain");
    LobeHubPasskeyPrompt *prompt = [[LobeHubPasskeyPrompt alloc] init];
    prompt.done = dispatch_semaphore_create(0);
    // `query` outlives the block: this thread waits for the prompt to end.
    const PasskeyQuery *asked = &query;
    dispatch_async(dispatch_get_main_queue(), ^{
      // The person just pressed a button in it.
      prompt.window = NSApp.keyWindow ?: NSApp.mainWindow;
      if (!prompt.window) return [prompt finish:Result::Error("FAILED", "There is no window")];
      prompt.controller = CreateController(*asked);
      prompt.controller.delegate = prompt;
      prompt.controller.presentationContextProvider = prompt;
      [prompt.controller performRequests];
    });
    dispatch_semaphore_wait(prompt.done, DISPATCH_TIME_FOREVER);
    return prompt.result;
  }
  return Result::Error("UNSUPPORTED", "Passkeys derive secrets for apps from macOS 15 on");
}

}  // namespace device_key
