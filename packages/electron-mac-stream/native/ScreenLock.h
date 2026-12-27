#pragma once

#include <cstdint>
#include <string>

namespace lobestream {

bool IsScreenLocked();
bool DeclareUserActivity();
void TypeText(const std::string &utf8);
void TapKey(uint16_t keyCode);
bool LockScreen();

}  // namespace lobestream
