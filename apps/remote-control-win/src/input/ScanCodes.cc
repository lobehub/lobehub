#include "input/ScanCodes.h"

#include <string>
#include <unordered_map>

namespace lobe::input {

std::optional<uint32_t> ScanCodeForCode(std::string_view code) {
  static const std::unordered_map<std::string_view, uint32_t> named = {
      {"AltLeft", 0x38},         {"AltRight", 0xe038},     {"ArrowDown", 0xe050},   {"ArrowLeft", 0xe04b},
      {"ArrowRight", 0xe04d},    {"ArrowUp", 0xe048},      {"Backquote", 0x29},     {"Backslash", 0x2b},
      {"Backspace", 0x0e},       {"BracketLeft", 0x1a},    {"BracketRight", 0x1b},  {"CapsLock", 0x3a},
      {"Comma", 0x33},           {"ContextMenu", 0xe05d},  {"ControlLeft", 0x1d},   {"ControlRight", 0xe01d},
      {"Delete", 0xe053},        {"End", 0xe04f},          {"Enter", 0x1c},         {"Equal", 0x0d},
      {"Escape", 0x01},          {"F11", 0x57},            {"F12", 0x58},           {"Home", 0xe047},
      {"Insert", 0xe052},        {"IntlBackslash", 0x56},  {"MetaLeft", 0xe05b},    {"MetaRight", 0xe05c},
      {"Minus", 0x0c},           {"NumLock", 0x45},        {"Numpad0", 0x52},       {"Numpad1", 0x4f},
      {"Numpad2", 0x50},         {"Numpad3", 0x51},        {"Numpad4", 0x4b},       {"Numpad5", 0x4c},
      {"Numpad6", 0x4d},         {"Numpad7", 0x47},        {"Numpad8", 0x48},       {"Numpad9", 0x49},
      {"NumpadAdd", 0x4e},       {"NumpadDecimal", 0x53},  {"NumpadDivide", 0xe035}, {"NumpadEnter", 0xe01c},
      {"NumpadMultiply", 0x37},  {"NumpadSubtract", 0x4a}, {"PageDown", 0xe051},    {"PageUp", 0xe049},
      {"Period", 0x34},          {"Quote", 0x28},          {"ScrollLock", 0x46},    {"Semicolon", 0x27},
      {"ShiftLeft", 0x2a},       {"ShiftRight", 0x36},     {"Slash", 0x35},         {"Space", 0x39},
      {"Tab", 0x0f},
  };
  if (code.size() == 4 && code.substr(0, 3) == "Key" && code[3] >= 'A' && code[3] <= 'Z') {
    // Letters by keyboard row, as their scan codes run.
    static const std::pair<uint32_t, std::string_view> rows[] = {{0x10, "QWERTYUIOP"}, {0x1e, "ASDFGHJKL"}, {0x2c, "ZXCVBNM"}};
    for (const auto &[first, letters] : rows) {
      size_t index = letters.find(code[3]);
      if (index != std::string_view::npos) return first + static_cast<uint32_t>(index);
    }
  }
  if (code.size() == 6 && code.substr(0, 5) == "Digit" && code[5] >= '0' && code[5] <= '9') {
    // The digit row runs 1…9 then 0.
    return code[5] == '0' ? 0x0b : 0x01 + static_cast<uint32_t>(code[5] - '0');
  }
  if (code.size() >= 2 && code.size() <= 3 && code[0] == 'F') {
    bool digits = true;
    for (char c : code.substr(1)) digits = digits && c >= '0' && c <= '9';
    if (digits) {
      int number = std::stoi(std::string(code.substr(1)));
      if (number >= 1 && number <= 10) return 0x3a + static_cast<uint32_t>(number);
    }
  }
  auto it = named.find(code);
  if (it == named.end()) return std::nullopt;
  return it->second;
}

}  // namespace lobe::input
