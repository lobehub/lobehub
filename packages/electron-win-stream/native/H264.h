#pragma once

#include <cstdint>
#include <vector>

namespace lobe {

// One access unit as the streaming transport takes it: AVCC (4-byte big-endian length before each
// NAL unit) without parameter sets or access unit delimiters, which travel in paramSets.
struct AvccAccessUnit {
  std::vector<uint8_t> data;
  std::vector<std::vector<uint8_t>> paramSets;
  bool key = false;
};

// Splits an Annex-B access unit (what Media Foundation's H.264 encoders output) into AVCC.
AvccAccessUnit AnnexBToAvcc(const uint8_t *bytes, size_t size);

}  // namespace lobe
