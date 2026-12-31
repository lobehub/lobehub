#include "stream/DropProbe.h"

#include <cmath>
#include <cstdio>
#include <cstdlib>

namespace lobe::stream {

using nlohmann::json;

namespace {

constexpr size_t kAppUnits = 256;

bool IsUnit(double value) { return std::isfinite(value) && value >= 0 && value <= 1; }

std::optional<double> UnitField(const json &object, const char *key) {
  auto it = object.find(key);
  if (it == object.end() || !it->is_number()) return std::nullopt;
  double value = it->get<double>();
  if (!IsUnit(value)) return std::nullopt;
  return value;
}

}  // namespace

json DropTargetMessage(const DropTarget &target) {
  json message = {{"type", "drop-target"}, {"droppable", target.droppable}};
  if (target.app) message["app"] = files::Utf16Prefix(*target.app, kAppUnits);
  if (target.rect)
    message["rect"] = {{"x", target.rect->x}, {"y", target.rect->y}, {"width", target.rect->width}, {"height", target.rect->height}};
  return message;
}

std::string ProbePointLine(double x, double y) {
  char line[64];
  snprintf(line, sizeof(line), "%.6f %.6f\n", IsUnit(x) ? x : 0.0, IsUnit(y) ? y : 0.0);
  return line;
}

std::optional<std::pair<double, double>> ParseProbePoint(const std::string &line) {
  const char *text = line.c_str();
  char *end = nullptr;
  double x = strtod(text, &end);
  if (end == text || *end != ' ') return std::nullopt;
  const char *second = end + 1;
  double y = strtod(second, &end);
  if (end == second) return std::nullopt;
  while (*end == '\r' || *end == ' ') end++;
  if (*end != '\0' || !IsUnit(x) || !IsUnit(y)) return std::nullopt;
  return std::make_pair(x, y);
}

std::string ProbeAnswerLine(const DropTarget &target) { return DropTargetMessage(target).dump() + "\n"; }

std::optional<DropTarget> ParseProbeAnswer(const std::string &line) {
  auto answer = json::parse(line, nullptr, false);
  if (!answer.is_object()) return std::nullopt;
  auto droppable = answer.find("droppable");
  if (droppable == answer.end() || !droppable->is_boolean()) return std::nullopt;
  DropTarget target;
  target.droppable = droppable->get<bool>();
  if (auto app = answer.find("app"); app != answer.end()) {
    if (!app->is_string()) return std::nullopt;
    target.app = files::Utf16Prefix(app->get<std::string>(), kAppUnits);
  }
  if (auto rect = answer.find("rect"); rect != answer.end()) {
    if (!rect->is_object()) return std::nullopt;
    auto x = UnitField(*rect, "x"), y = UnitField(*rect, "y"), width = UnitField(*rect, "width"), height = UnitField(*rect, "height");
    if (!x || !y || !width || !height) return std::nullopt;
    target.rect = PictureRect{*x, *y, *width, *height};
  }
  return target;
}

}  // namespace lobe::stream
