#include "stream/StreamProtocol.h"

#include <cmath>
#include <nlohmann/json.hpp>

namespace lobe::stream {
namespace {

using nlohmann::json;

struct Bad {};

const json &Field(const json &object, const char *key) {
  auto it = object.find(key);
  if (it == object.end()) throw Bad{};
  return *it;
}

const json *Optional(const json &object, const char *key) {
  auto it = object.find(key);
  return it == object.end() ? nullptr : &*it;
}

std::string String(const json &value, size_t maxLength, size_t minLength = 0) {
  if (!value.is_string()) throw Bad{};
  auto text = value.get<std::string>();
  // zod counts UTF-16 units; bytes are at least as many, so this never admits more.
  if (text.size() < minLength) throw Bad{};
  if (text.size() > maxLength * 3) throw Bad{};
  return text;
}

double Finite(const json &value) {
  if (!value.is_number()) throw Bad{};
  double number = value.get<double>();
  if (!std::isfinite(number)) throw Bad{};
  return number;
}

double Unit(const json &value) {
  double number = Finite(value);
  if (number < 0 || number > 1) throw Bad{};
  return number;
}

int64_t Integer(const json &value, double min = -9e15, double max = 9e15) {
  double number = Finite(value);
  if (std::floor(number) != number || number < min || number > max) throw Bad{};
  return static_cast<int64_t>(number);
}

bool Bool(const json &value) {
  if (!value.is_boolean()) throw Bad{};
  return value.get<bool>();
}

bool Pressed(const json &value) {
  auto phase = String(value, 8);
  if (phase == "down") return true;
  if (phase == "up") return false;
  throw Bad{};
}

// A windowId, when present, names a streamed window: such input is not the desktop's.
bool ForWindow(const json &object) {
  const json *window = Optional(object, "windowId");
  if (!window) return false;
  Integer(*window, 1, 4294967295.0);
  return true;
}

control::Hello HelloFrom(const json &value) {
  control::Hello hello;
  const json &decoders = Field(value, "decoders");
  if (!decoders.is_object()) throw Bad{};
  hello.h264 = Bool(Field(decoders, "h264"));
  hello.hevc = Bool(Field(decoders, "hevc"));
  hello.protocol = static_cast<int>(Integer(Field(value, "protocol")));
  hello.viewerName = String(Field(value, "viewerName"), 200);
  if (const json *credential = Optional(value, "unattendedCredential")) hello.unattendedCredential = String(*credential, 128);
  if (const json *rdpUdp = Optional(value, "rdpUdp")) hello.rdpUdp = Bool(*rdpUdp);
  if (const json *viewport = Optional(value, "viewport")) {
    if (!viewport->is_object()) throw Bad{};
    hello.viewport = Size{static_cast<int>(Integer(Field(*viewport, "width"), 1, 16384)),
                          static_cast<int>(Integer(Field(*viewport, "height"), 1, 16384))};
  }
  return hello;
}

control::QualityLimits QualityFrom(const json &value) {
  Quality quality;
  if (const json *v = Optional(value, "maxBitrate")) quality.maxBitrate = static_cast<double>(Integer(*v, 100'000, 200'000'000));
  if (const json *v = Optional(value, "maxShortSide")) quality.maxShortSide = static_cast<int>(Integer(*v, 240, 4320));
  if (const json *v = Optional(value, "scale")) {
    int64_t scale = Integer(*v, 1, 2);
    quality.scale = static_cast<int>(scale);
  }
  return {quality};
}

ControlMessage ControlFrom(const json &value) {
  auto type = String(Field(value, "type"), 64);
  if (type == "hello") return HelloFrom(value);
  if (type == "select") {
    const json &source = Field(value, "source");
    if (!source.is_object()) throw Bad{};
    auto kind = String(Field(source, "kind"), 16);
    if (kind != "display" && kind != "window" && kind != "simulator" && kind != "android") throw Bad{};
    return control::Select{kind};
  }
  if (type == "quality") return QualityFrom(value);
  if (type == "ping") return control::Ping{Finite(Field(value, "t"))};
  if (type == "bye") return control::Bye{};
  if (type == "list-windows") return control::ListWindows{};
  if (type == "audio") return control::Audio{Bool(Field(value, "enabled"))};
  if (type == "unlock") {
    String(Field(value, "password"), 512, 1);
    return control::Unlock{};
  }
  if (type == "drop-hover") return control::DropHover{Unit(Field(value, "x")), Unit(Field(value, "y"))};
  if (type == "rdp-drop") {
    control::RdpDrop drop;
    drop.id = Integer(Field(value, "id"), 0, 2147483647.0);
    drop.x = static_cast<int>(Integer(Field(value, "x"), 0, 16384));
    drop.y = static_cast<int>(Integer(Field(value, "y"), 0, 16384));
    const json &names = Field(value, "names");
    if (!names.is_array() || names.empty() || names.size() > kMaxRdpDropNames) throw Bad{};
    for (const auto &name : names) {
      auto text = String(name, 255, 1);
      if (!IsDropName(text)) throw Bad{};
      drop.names.push_back(std::move(text));
    }
    return drop;
  }  if (type == "rdp-drag-out") {
    control::RdpDragOut drag;
    drag.id = Integer(Field(value, "id"), 0, 2147483647.0);
    drag.x = static_cast<int>(Integer(Field(value, "x"), 0, 16384));
    drag.y = static_cast<int>(Integer(Field(value, "y"), 0, 16384));
    return drag;
  }
  if (type == "rdp-frame-rate") {
    int fps = static_cast<int>(Integer(Field(value, "fps"), 30, 60));
    if (fps != 30 && fps != 60) throw Bad{};
    return control::RdpFrameRate{fps};
  }

  throw Bad{};
}

InputMessage InputFrom(const json &value) {
  auto type = String(Field(value, "t"), 16);
  int64_t s = Integer(Field(value, "s"));
  if (type == "mouse") {
    auto button = String(Field(value, "button"), 8);
    input::Mouse mouse;
    if (button == "left") mouse.button = input::Button::Left;
    else if (button == "right") mouse.button = input::Button::Right;
    else if (button == "middle") mouse.button = input::Button::Middle;
    else throw Bad{};
    mouse.down = Pressed(Field(value, "phase"));
    mouse.s = s;
    mouse.x = Unit(Field(value, "x"));
    mouse.y = Unit(Field(value, "y"));
    if (ForWindow(value)) return input::Other{s};
    return mouse;
  }
  if (type == "mouse-move") {
    input::MouseMove move{s, Unit(Field(value, "x")), Unit(Field(value, "y"))};
    if (ForWindow(value)) return input::Other{s};
    return move;
  }
  if (type == "wheel") {
    input::Wheel wheel{Finite(Field(value, "dx")), Finite(Field(value, "dy")), s, Unit(Field(value, "x")), Unit(Field(value, "y"))};
    if (ForWindow(value)) return input::Other{s};
    return wheel;
  }
  if (type == "key") {
    input::Key key{String(Field(value, "code"), 32), Pressed(Field(value, "phase")), s};
    if (ForWindow(value)) return input::Other{s};
    return key;
  }
  if (type == "touch") {
    auto phase = String(Field(value, "phase"), 8);
    input::Touch touch;
    if (phase == "down") touch.phase = input::TouchPhase::Down;
    else if (phase == "move") touch.phase = input::TouchPhase::Move;
    else if (phase == "up") touch.phase = input::TouchPhase::Up;
    else throw Bad{};
    const json &points = Field(value, "points");
    if (!points.is_array() || points.empty() || points.size() > 2 || !points[0].is_object()) throw Bad{};
    touch.s = s;
    touch.x = Unit(Field(points[0], "x"));
    touch.y = Unit(Field(points[0], "y"));
    return touch;
  }
  if (type == "gesture" || type == "button") return input::Other{s};
  throw Bad{};
}

template <typename T, typename F> std::optional<T> Parse(std::string_view text, F from) {
  json value = json::parse(text.begin(), text.end(), nullptr, false);
  if (value.is_discarded() || !value.is_object()) return std::nullopt;
  try {
    return from(value);
  } catch (const Bad &) {
    return std::nullopt;
  } catch (const json::exception &) {
    return std::nullopt;
  }
}

}  // namespace

bool IsDropName(std::string_view name) {
  if (name.empty() || name == "." || name == ".." || name.back() == '.' || name.back() == ' ') return false;
  size_t units = 0;
  for (unsigned char c : name) {
    if (c < 0x20 || c == 0x7f) return false;
    if (c == '\\' || c == '/' || c == ':' || c == '*' || c == '?' || c == '"' || c == '<' || c == '>' || c == '|') return false;
    // A lead byte starts a character; four-byte ones are two UTF-16 units.
    if ((c & 0xC0) != 0x80) units += c >= 0xF0 ? 2 : 1;
  }
  return units <= 255;
}

int64_t SequenceOf(const InputMessage &message) {
  return std::visit([](const auto &m) { return m.s; }, message);
}

bool IsMove(const InputMessage &message) {
  if (std::holds_alternative<input::MouseMove>(message)) return true;
  auto *touch = std::get_if<input::Touch>(&message);
  return touch && touch->phase == input::TouchPhase::Move;
}

std::optional<ControlMessage> ParseControl(std::string_view text) { return Parse<ControlMessage>(text, ControlFrom); }

std::optional<InputMessage> ParseInput(std::string_view text) { return Parse<InputMessage>(text, InputFrom); }

std::optional<CongestionSignal> ParseStats(std::string_view text) {
  return Parse<CongestionSignal>(text, [](const json &value) {
    if (String(Field(value, "t"), 4) != "rx") throw Bad{};
    CongestionSignal signal;
    signal.delayGradientMs = Finite(Field(value, "delayGradientMs"));
    signal.intervalMs = Finite(Field(value, "intervalMs"));
    if (signal.intervalMs <= 0) throw Bad{};
    signal.lost = Integer(Field(value, "lost"), 0);
    signal.receivedPackets = Integer(Field(value, "receivedPackets"), 0);
    Integer(Field(value, "receivedBytes"), 0);
    return signal;
  });
}

void PointerOrder::Applied(int64_t sequence) {
  if (!last_ || sequence > *last_) last_ = sequence;
}

bool PointerOrder::AcceptMove(int64_t sequence) {
  if (last_ && sequence <= *last_) return false;
  last_ = sequence;
  return true;
}

}  // namespace lobe::stream
