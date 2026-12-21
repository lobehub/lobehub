#import "Pasteboard.h"

#import <AppKit/AppKit.h>

namespace lobestream {

namespace {

NSPasteboard *Open(const std::string &name) {
  if (name.empty()) return NSPasteboard.generalPasteboard;
  return [NSPasteboard pasteboardWithName:@(name.c_str())];
}

void Assign(NSData *data, std::vector<uint8_t> *out) {
  out->assign((const uint8_t *)data.bytes, (const uint8_t *)data.bytes + data.length);
}

}  // namespace

bool ReadPasteboard(const std::string &name, PasteboardContent *out) {
  @autoreleasepool {
    NSPasteboard *pasteboard = Open(name);
    NSArray<NSPasteboardType> *types = pasteboard.types;
    if (![types containsObject:NSPasteboardTypeFileURL]) {
      NSData *png = [pasteboard dataForType:NSPasteboardTypePNG];
      if (!png) {
        NSData *tiff = [pasteboard dataForType:NSPasteboardTypeTIFF];
        NSBitmapImageRep *image = tiff ? [NSBitmapImageRep imageRepWithData:tiff] : nil;
        png = [image representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
      }
      if (png) {
        out->mime = "image/png";
        Assign(png, &out->data);
        return true;
      }
    }
    NSString *text = [pasteboard stringForType:NSPasteboardTypeString];
    if (!text) return false;
    out->mime = "text/plain";
    Assign([text dataUsingEncoding:NSUTF8StringEncoding], &out->data);
    return true;
  }
}

bool WritePasteboard(const std::string &name, const std::string &mime, const uint8_t *data, size_t size) {
  @autoreleasepool {
    NSPasteboard *pasteboard = Open(name);
    NSData *bytes = [NSData dataWithBytes:data length:size];
    if (mime == "image/png") {
      NSBitmapImageRep *image = [NSBitmapImageRep imageRepWithData:bytes];
      NSData *tiff = image.TIFFRepresentation;
      if (!tiff) return false;
      [pasteboard declareTypes:@[ NSPasteboardTypePNG, NSPasteboardTypeTIFF ] owner:nil];
      return [pasteboard setData:bytes forType:NSPasteboardTypePNG] &&
             [pasteboard setData:tiff forType:NSPasteboardTypeTIFF];
    }
    NSString *text = [[NSString alloc] initWithData:bytes encoding:NSUTF8StringEncoding];
    if (!text) return false;
    [pasteboard declareTypes:@[ NSPasteboardTypeString ] owner:nil];
    return [pasteboard setString:text forType:NSPasteboardTypeString];
  }
}

}  // namespace lobestream
