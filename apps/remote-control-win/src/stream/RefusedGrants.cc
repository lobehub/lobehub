#include "stream/RefusedGrants.h"

#include <fstream>
#include <nlohmann/json.hpp>

namespace lobe::stream {

using nlohmann::json;

namespace {

// No grant to a screen outlives a day (device.decideDeviceStream); the second covers a clock set back.
constexpr double kKeepMs = 48.0 * 60 * 60 * 1000;

}  // namespace

// Read each time: the publisher this one replaced may have written since.
void RefusedGrants::Load(double nowMs) {
  if (!file_.empty()) {
    std::ifstream in(file_, std::ios::binary);
    json saved = in ? json::parse(in, nullptr, false) : json();
    if (saved.is_object()) {
      for (auto it = saved.begin(); it != saved.end(); ++it) {
        if (it.value().is_number()) refused_.emplace(it.key(), it.value().get<double>());
      }
    }
  }
  std::erase_if(refused_, [nowMs](const auto &entry) { return entry.second + kKeepMs < nowMs; });
}

bool RefusedGrants::Contains(const std::string &grantId, double nowMs) {
  Load(nowMs);
  return refused_.count(grantId) > 0;
}

bool RefusedGrants::Add(const std::string &grantId, double nowMs) {
  Load(nowMs);
  refused_[grantId] = nowMs;
  if (file_.empty()) return true;
  auto temporary = file_;
  temporary += ".new";
  {
    std::ofstream out(temporary, std::ios::binary | std::ios::trunc);
    out << json(refused_).dump(-1, ' ', false, json::error_handler_t::replace);
    out.close();
    if (!out) return false;
  }
  std::error_code error;
  std::filesystem::rename(temporary, file_, error);
  return !error;
}

}  // namespace lobe::stream
