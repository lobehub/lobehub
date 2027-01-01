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

// ReadPasteboard for a clipboard that is passed on without anyone asking: also false for what a
// password manager marked concealed, what an app put there only for a moment, a copied file, and what
// Universal Clipboard brought from another device (two Macs would pass it back and forth).
bool ReadSyncablePasteboard(const std::string &name, PasteboardContent *out);

// Grows with every change of the pasteboard. Reads no contents, so macOS never asks about it.
long PasteboardChangeCount(const std::string &name);

// Whether macOS lets this process read the pasteboard without asking the user each time.
bool PasteboardReadsSilently(const std::string &name);

// Replaces the pasteboard's contents. An image is written as PNG and TIFF, which every app reads.
// `current_host_only` keeps it from Universal Clipboard. Returns false for text that is not UTF-8 or
// an image that does not decode.
bool WritePasteboard(const std::string &name, const std::string &mime, const uint8_t *data, size_t size,
                     bool current_host_only);

}  // namespace lobestream
