#pragma once

#include <cstddef>
#include <cstdint>
#include <string>
#include <vector>

namespace lobestream {

struct PasteboardContent {
  std::string mime;  // "image/png" or "text/plain" (UTF-8)
  std::vector<uint8_t> data;
};

// Reads a pasteboard: an image (as PNG, converted from TIFF when that is all there is) or else text.
// A copied file offers its icon as an image; then the text (its name) is read instead. Returns false
// when it holds neither. `name` empty means the general pasteboard (the Mac's clipboard).
bool ReadPasteboard(const std::string &name, PasteboardContent *out);

// Replaces the pasteboard's contents. An image is written as PNG and TIFF, which every app reads.
// Returns false for text that is not UTF-8 or an image that does not decode.
bool WritePasteboard(const std::string &name, const std::string &mime, const uint8_t *data, size_t size);

}  // namespace lobestream
