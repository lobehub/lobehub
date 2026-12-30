#import "ScreenLock.h"

#import <ApplicationServices/ApplicationServices.h>
#import <Foundation/Foundation.h>
#import <IOKit/pwr_mgt/IOPMLib.h>

#include <dlfcn.h>

namespace lobestream {

namespace {

IOPMAssertionID userActivityAssertion = kIOPMNullAssertionID;

CGEventSourceRef EventSource() {
  static CGEventSourceRef source = CGEventSourceCreate(kCGEventSourceStateHIDSystemState);
  return source;
}

void PostKey(uint16_t keyCode, bool down, const UniChar *chars, UniCharCount length) {
  CGEventRef event = CGEventCreateKeyboardEvent(EventSource(), keyCode, down);
  if (!event) return;
  if (length > 0) CGEventKeyboardSetUnicodeString(event, length, chars);
  CGEventPost(kCGHIDEventTap, event);
  CFRelease(event);
}

}  // namespace

bool IsScreenLocked() {
  CFDictionaryRef session = CGSessionCopyCurrentDictionary();
  if (!session) return false;
  CFBooleanRef locked = (CFBooleanRef)CFDictionaryGetValue(session, CFSTR("CGSSessionScreenIsLocked"));
  bool result = locked && CFGetTypeID(locked) == CFBooleanGetTypeID() && CFBooleanGetValue(locked);
  CFRelease(session);
  return result;
}

// Waking the display by moving the pointer only shows the lock screen as for a notification
// (loginwindow logs "_wakeForIncomingMessage ... don't start the Unlock") and drops typed keys;
// declared user activity brings up the password field like a person touching the Mac.
bool DeclareUserActivity() {
  return IOPMAssertionDeclareUserActivity(CFSTR("LobeHub remote view"), kIOPMUserActiveLocal,
                                          &userActivityAssertion) == kIOReturnSuccess;
}

// Characters, not key codes: the password reaches the field whatever the Mac's keyboard layout or
// input source.
void TypeText(const std::string &utf8) {
  NSString *text = [NSString stringWithUTF8String:utf8.c_str()];
  if (!text) return;
  NSUInteger index = 0;
  while (index < text.length) {
    NSRange range = [text rangeOfComposedCharacterSequenceAtIndex:index];
    UniChar chars[16];
    UniCharCount length = MIN(range.length, (NSUInteger)16);
    [text getCharacters:chars range:NSMakeRange(range.location, length)];
    PostKey(0, true, chars, length);
    PostKey(0, false, chars, length);
    index = NSMaxRange(range);
  }
}

void TapKey(uint16_t keyCode) {
  PostKey(keyCode, true, nullptr, 0);
  PostKey(keyCode, false, nullptr, 0);
}

// No public API locks the screen; loginwindow's SACLockScreenImmediate is what the Lock Screen menu
// item calls.
bool LockScreen() {
  static void *login = dlopen("/System/Library/PrivateFrameworks/login.framework/Versions/Current/login", RTLD_LAZY);
  using LockFn = int (*)();
  static LockFn lock = login ? (LockFn)dlsym(login, "SACLockScreenImmediate") : nullptr;
  if (!lock) return false;
  lock();
  return true;
}

}  // namespace lobestream
