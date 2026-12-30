#pragma once

// The stream's DataChannel messages a desktop publisher handles, parsed with the limits of
// packages/electron-client-ipc/src/streaming/protocol.ts. Every message from the viewer is
// untrusted: one that does not parse, or that this publisher has no use for, is nothing.

#include <cstdint>
#include <optional>
#include <string>
#include <string_view>
#include <variant>

#include "stream/Policy.h"

namespace lobe::stream {

constexpr int kStreamProtocolVersion = 1;

namespace control {
struct Hello {
  bool h264 = false;
  bool hevc = false;
  int protocol = 0;
  std::string viewerName;
  std::optional<std::string> unattendedCredential;
  std::optional<Size> viewport;
};
// kind is display, window, simulator or android; only the desktop is streamed from Windows.
struct Select { std::string kind; };
struct QualityLimits { Quality quality; };
struct Ping { double t = 0; };
struct Bye {};
struct ListWindows {};
struct Audio { bool enabled = false; };
struct Unlock {};
// Files are dragged over this point (0..1) of the picture.
struct DropHover { double x = 0; double y = 0; };
}  // namespace control

using ControlMessage = std::variant<control::Hello, control::Select, control::QualityLimits, control::Ping, control::Bye,
                                    control::ListWindows, control::Audio, control::Unlock, control::DropHover>;

namespace input {
enum class Button { Left, Right, Middle };
struct Mouse { Button button = Button::Left; bool down = false; int64_t s = 0; double x = 0; double y = 0; };
struct MouseMove { int64_t s = 0; double x = 0; double y = 0; };
struct Wheel { double dx = 0; double dy = 0; int64_t s = 0; double x = 0; double y = 0; };
struct Key { std::string code; bool down = false; int64_t s = 0; };
// A touch screen viewer's first finger, which drives the left button.
enum class TouchPhase { Down, Move, Up };
struct Touch { TouchPhase phase = TouchPhase::Down; int64_t s = 0; double x = 0; double y = 0; };
// A message for a window stream, a touch screen or a device button: ordered, but not applied here.
struct Other { int64_t s = 0; };
}  // namespace input

using InputMessage = std::variant<input::Mouse, input::MouseMove, input::Wheel, input::Key, input::Touch, input::Other>;

int64_t SequenceOf(const InputMessage &message);
bool IsMove(const InputMessage &message);

std::optional<ControlMessage> ParseControl(std::string_view text);
std::optional<InputMessage> ParseInput(std::string_view text);
std::optional<CongestionSignal> ParseStats(std::string_view text);

// Orders input across the reliable channel and the unordered pointer channel: a move is applied only
// when it is newer than everything applied so far.
class PointerOrder {
 public:
  void Applied(int64_t sequence);
  bool AcceptMove(int64_t sequence);

 private:
  std::optional<int64_t> last_;
};

}  // namespace lobe::stream
