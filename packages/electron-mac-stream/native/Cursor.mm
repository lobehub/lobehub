#import "Cursor.h"

#import <AppKit/AppKit.h>
#include <CommonCrypto/CommonDigest.h>

namespace lobestream {

// NSCursor.currentSystemCursor is the cursor the window server shows, whichever app set it (a
// browser's pointing hand, a text I-beam), so the viewer can draw the same shape on its own pointer.
bool ReadCurrentCursor(const std::string &knownHash, CursorShape *shape) {
  @autoreleasepool {
    NSCursor *cursor = [NSCursor currentSystemCursor];
    if (!cursor) return false;
    NSImage *image = cursor.image;
    CGImageRef cgImage = [image CGImageForProposedRect:NULL context:nil hints:nil];
    if (!cgImage) return false;
    CFDataRef pixels = CGDataProviderCopyData(CGImageGetDataProvider(cgImage));
    if (!pixels) return false;

    NSPoint hot = cursor.hotSpot;
    CC_SHA256_CTX context;
    CC_SHA256_Init(&context);
    CC_SHA256_Update(&context, CFDataGetBytePtr(pixels), (CC_LONG)CFDataGetLength(pixels));
    double geometry[4] = {hot.x, hot.y, image.size.width, image.size.height};
    CC_SHA256_Update(&context, geometry, sizeof(geometry));
    unsigned char digest[CC_SHA256_DIGEST_LENGTH];
    CC_SHA256_Final(digest, &context);
    CFRelease(pixels);

    char hex[33];
    for (int i = 0; i < 16; i++) snprintf(hex + i * 2, 3, "%02x", digest[i]);
    shape->hash = hex;
    shape->hotX = hot.x;
    shape->hotY = hot.y;
    shape->width = image.size.width;
    shape->height = image.size.height;
    if (shape->hash == knownHash) return true;

    NSBitmapImageRep *rep = [[NSBitmapImageRep alloc] initWithCGImage:cgImage];
    NSData *png = [rep representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
    if (png) shape->png.assign((const uint8_t *)png.bytes, (const uint8_t *)png.bytes + png.length);
    return true;
  }
}

}  // namespace lobestream
