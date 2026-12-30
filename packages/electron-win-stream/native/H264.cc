#include "H264.h"

namespace lobe {
namespace {

constexpr uint8_t kNalIdr = 5;
constexpr uint8_t kNalSps = 7;
constexpr uint8_t kNalPps = 8;
constexpr uint8_t kNalAud = 9;

// The offset of the start code at or after `from`, and its length (3 or 4); size when none is left.
size_t FindStartCode(const uint8_t *bytes, size_t size, size_t from, size_t &length) {
  for (size_t i = from; i + 3 <= size; i++) {
    if (bytes[i] != 0 || bytes[i + 1] != 0) continue;
    if (bytes[i + 2] == 1) {
      length = 3;
      return i;
    }
    if (i + 4 <= size && bytes[i + 2] == 0 && bytes[i + 3] == 1) {
      length = 4;
      return i;
    }
  }
  length = 0;
  return size;
}

void AppendLengthPrefixed(std::vector<uint8_t> &out, const uint8_t *nal, size_t size) {
  out.push_back(static_cast<uint8_t>(size >> 24));
  out.push_back(static_cast<uint8_t>(size >> 16));
  out.push_back(static_cast<uint8_t>(size >> 8));
  out.push_back(static_cast<uint8_t>(size));
  out.insert(out.end(), nal, nal + size);
}

}  // namespace

AvccAccessUnit AnnexBToAvcc(const uint8_t *bytes, size_t size) {
  AvccAccessUnit unit;
  size_t length = 0;
  size_t start = FindStartCode(bytes, size, 0, length);
  while (start < size) {
    size_t nalStart = start + length;
    size_t nextLength = 0;
    size_t next = FindStartCode(bytes, size, nalStart, nextLength);
    size_t nalEnd = next;
    // Trailing zero bytes belong to the next start code (or are padding), not to this NAL unit.
    while (nalEnd > nalStart && bytes[nalEnd - 1] == 0) nalEnd--;
    if (nalEnd > nalStart) {
      const uint8_t *nal = bytes + nalStart;
      size_t nalSize = nalEnd - nalStart;
      uint8_t type = nal[0] & 0x1f;
      if (type == kNalSps || type == kNalPps) {
        unit.paramSets.emplace_back(nal, nal + nalSize);
      } else if (type != kNalAud) {
        if (type == kNalIdr) unit.key = true;
        AppendLengthPrefixed(unit.data, nal, nalSize);
      }
    }
    start = next;
    length = nextLength;
  }
  return unit;
}

}  // namespace lobe
