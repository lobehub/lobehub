#pragma once

#include <nlohmann/json.hpp>
#include <optional>
#include <string>
#include <utility>

#include "stream/FileReceiver.h"

namespace lobe::stream {

// The drop-target message for the viewer: `rect` only over a window, `app` cut to what the viewer
// takes.
nlohmann::json DropTargetMessage(const DropTarget &target);

// The drop probe's lines (--drop-probe, media/WindowsDropProbe.h). The publisher writes one point a
// line, "x y" as 0..1 of the screen of the session the probe runs in, the way drop-hover carries it;
// the probe answers each with one line, the drop-target message for that point.
std::string ProbePointLine(double x, double y);
// Nothing for a line that is not two numbers in 0..1.
std::optional<std::pair<double, double>> ParseProbePoint(const std::string &line);
std::string ProbeAnswerLine(const DropTarget &target);
// Nothing for a line that is not a drop-target the viewer would take.
std::optional<DropTarget> ParseProbeAnswer(const std::string &line);

}  // namespace lobe::stream
