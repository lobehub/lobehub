#pragma once

#include <cstdint>
#include <optional>
#include <string_view>

namespace lobe::input {

// The PC/AT set-1 scan code (0xE0xx for an extended key) for a KeyboardEvent.code, so the PC's
// keyboard layout decides what a key types; nothing when a PC keyboard has no such key. The table
// is input/windowsScanCodes.ts of the Electron publisher.
std::optional<uint32_t> ScanCodeForCode(std::string_view code);

}  // namespace lobe::input
