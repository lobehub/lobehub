#pragma once

#include <cstdint>
#include <string>
#include <vector>

namespace lobestream {

struct CursorShape {
  std::string hash;
  double hotX = 0;
  double hotY = 0;
  double width = 0;
  double height = 0;
  std::vector<uint8_t> png;
};

bool ReadCurrentCursor(const std::string &knownHash, CursorShape *shape);

}  // namespace lobestream
