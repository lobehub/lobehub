#include "stream/Policy.h"

#include <algorithm>
#include <cctype>
#include <cmath>
#include <limits>
#include <sstream>
#include <vector>

namespace lobe::stream {

const char *LinkName(Link link) {
  switch (link) {
    case Link::Lan: return "lan";
    case Link::Direct: return "direct";
    case Link::Relay: return "relay";
  }
  return "direct";
}

BitrateLimits DisplayBitrate(std::optional<Link> link) {
  if (link == Link::Lan) return {40'000'000, 100'000'000, 2'000'000};
  return {12'000'000, 25'000'000, 1'000'000};
}

BitrateLimits LimitBitrate(BitrateLimits profile, std::optional<double> maxBitrate) {
  if (!maxBitrate) return profile;
  return {std::min(profile.initial, *maxBitrate), *maxBitrate, std::min(profile.min, *maxBitrate)};
}

std::optional<double> RelayedCeiling(std::optional<Link> link, std::optional<double> maxBitrate, std::optional<double> relayMbps) {
  if (link != Link::Relay || !relayMbps) return maxBitrate;
  double relay = *relayMbps * 1'000'000;
  return maxBitrate ? std::min(*maxBitrate, relay) : relay;
}

double PacingFor(std::optional<Link> link, double maxBitrate) {
  return std::max(link == Link::Lan ? 250'000'000.0 : 60'000'000.0, maxBitrate * 2.4);
}

namespace {
constexpr double kLossThreshold = 0.05;
constexpr double kRisingDelayMs = 5;
constexpr double kDecreaseFactor = 0.85;
constexpr double kIncreasePerSecond = 0.05;
constexpr double kHoldAfterDecreaseMs = 300;
}  // namespace

Aimd::Aimd(BitrateLimits limits) : bitrate_(limits.initial), min_(limits.min), max_(limits.max) {}

uint32_t Aimd::current() const { return static_cast<uint32_t>(std::llround(bitrate_)); }

void Aimd::SetLimits(BitrateLimits limits) {
  if (bitrate_ >= max_) bitrate_ = std::max(bitrate_, limits.initial);
  max_ = limits.max;
  min_ = limits.min;
  bitrate_ = std::min(max_, std::max(min_, bitrate_));
}

uint32_t Aimd::Update(const CongestionSignal &signal, double nowMs) {
  double elapsedMs = nowMs - lastUpdateMs_.value_or(nowMs - signal.intervalMs);
  lastUpdateMs_ = nowMs;
  int64_t total = signal.lost + signal.receivedPackets;
  bool lossy = total > 0 && static_cast<double>(signal.lost) / static_cast<double>(total) > kLossThreshold;
  risingReports_ = signal.delayGradientMs > kRisingDelayMs ? risingReports_ + 1 : 0;
  bool congested = lossy || risingReports_ >= 2;
  if (congested) {
    if (nowMs - lastDecreaseMs_ >= kHoldAfterDecreaseMs) {
      bitrate_ *= kDecreaseFactor;
      lastDecreaseMs_ = nowMs;
    }
  } else if (risingReports_ == 0) {
    bitrate_ *= 1 + (kIncreasePerSecond * elapsedMs) / 1000;
  }
  bitrate_ = std::min(max_, std::max(min_, bitrate_));
  return current();
}

namespace {
int EvenFloor(double value) { return std::max(2, static_cast<int>(std::floor(value / 2)) * 2); }
}  // namespace

Size FitDisplaySize(int pixelWidth, int pixelHeight, std::optional<Size> viewport, std::optional<int> maxShortSide) {
  constexpr double inf = std::numeric_limits<double>::infinity();
  double boundWidth = std::min(3840.0, viewport ? static_cast<double>(viewport->width) : inf);
  double boundHeight = std::min(2160.0, viewport ? static_cast<double>(viewport->height) : inf);
  double scale = std::min({1.0, boundWidth / pixelWidth, boundHeight / pixelHeight,
                           (maxShortSide ? *maxShortSide : inf) / std::min(pixelWidth, pixelHeight)});
  return {EvenFloor(pixelWidth * scale), EvenFloor(pixelHeight * scale)};
}

std::optional<Size> CaptureViewport(std::optional<Link> link, std::optional<Size> viewport, std::optional<int> scale) {
  if (scale == 2) return std::nullopt;
  if (scale == 1) return viewport;
  return link == Link::Lan ? std::nullopt : viewport;
}

DisplayInfo AtDensity(DisplayInfo display, std::optional<int> scale) {
  if (scale == 1) {
    display.pixelWidth = static_cast<int>(std::lround(display.width));
    display.pixelHeight = static_cast<int>(std::lround(display.height));
  }
  return display;
}

QualityChange DisplayQualityChange(const Quality &previous, const Quality &next) {
  if (previous.maxShortSide != next.maxShortSide || previous.scale != next.scale) return QualityChange::Reopen;
  return previous.maxBitrate != next.maxBitrate ? QualityChange::Retune : QualityChange::None;
}

namespace {

std::string Lower(std::string text) {
  for (char &c : text) c = static_cast<char>(std::tolower(static_cast<unsigned char>(c)));
  return text;
}

bool StartsWith(const std::string &text, const char *prefix) { return text.rfind(prefix, 0) == 0; }

bool IsPrivate(const std::string &address) {
  std::string lower = Lower(address);
  if (StartsWith(lower, "10.") || StartsWith(lower, "192.168.") || StartsWith(lower, "169.254.") || StartsWith(lower, "fe80:"))
    return true;
  if (StartsWith(lower, "172.")) {
    int second = std::atoi(lower.c_str() + 4);
    return second >= 16 && second <= 31;
  }
  // fc00::/7
  if (lower.size() >= 5 && (StartsWith(lower, "fc") || StartsWith(lower, "fd")) && std::isxdigit(lower[2]) &&
      std::isxdigit(lower[3]) && lower[4] == ':')
    return true;
  return false;
}

struct End {
  std::string address;
  std::string type;
};

std::optional<End> EndOf(const std::string &line) {
  std::istringstream in(line);
  std::vector<std::string> parts;
  for (std::string part; in >> part;) parts.push_back(part);
  for (size_t i = 2; i + 1 < parts.size(); i++) {
    if (parts[i] == "typ") return End{parts[i - 2], parts[i + 1]};
  }
  return std::nullopt;
}

}  // namespace

std::optional<Link> ClassifyLink(const std::string &local, const std::string &remote) {
  auto l = EndOf(local);
  auto r = EndOf(remote);
  if (!l || !r) return std::nullopt;
  if (Lower(l->type).find("relay") != std::string::npos || Lower(r->type).find("relay") != std::string::npos) return Link::Relay;
  return IsPrivate(l->address) && IsPrivate(r->address) ? Link::Lan : Link::Direct;
}

}  // namespace lobe::stream
