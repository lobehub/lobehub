#pragma once

// The publisher's rules, as the TypeScript publisher has them (apps/desktop/src/main/modules/
// streaming: host/bitrate.ts, host/quality.ts, congestion/aimd.ts, sources/display.ts,
// transport/link.ts), so a Windows PC streams like the Electron publisher did.

#include <cstdint>
#include <optional>
#include <string>

namespace lobe::stream {

enum class Link { Lan, Direct, Relay };
const char *LinkName(Link link);

struct BitrateLimits {
  double initial = 0;
  double max = 0;
  double min = 0;
};

// The desktop's range on this path: more on the LAN.
BitrateLimits DisplayBitrate(std::optional<Link> link);
// The profile under the viewer's own ceiling, which may also lie above the path's usual one.
BitrateLimits LimitBitrate(BitrateLimits profile, std::optional<double> maxBitrate);
// The viewer's ceiling, lowered to the plan's relay bitrate while the session goes through the relay.
std::optional<double> RelayedCeiling(std::optional<Link> link, std::optional<double> maxBitrate, std::optional<double> relayMbps);
// How fast packets may leave: well above the encoder's ceiling, so a keyframe is spread, not held.
double PacingFor(std::optional<Link> link, double maxBitrate);

// What the viewer reports every ~100 ms on the stats channel.
struct CongestionSignal {
  double delayGradientMs = 0;
  double intervalMs = 0;
  int64_t lost = 0;
  int64_t receivedPackets = 0;
};

// Additive-increase / multiplicative-decrease bitrate control on the viewer's receiver reports:
// +5 %/s while the link is clean, ×0.85 on loss above 5 % or a queueing delay that keeps rising.
class Aimd {
 public:
  explicit Aimd(BitrateLimits limits);
  uint32_t current() const;
  // New limits for a running stream; a rate that sat at the old ceiling goes on from initial.
  void SetLimits(BitrateLimits limits);
  uint32_t Update(const CongestionSignal &signal, double nowMs);

 private:
  double bitrate_;
  double min_;
  double max_;
  std::optional<double> lastUpdateMs_;
  double lastDecreaseMs_ = -1e18;
  int risingReports_ = 0;
};

struct Size {
  int width = 0;
  int height = 0;
  bool operator==(const Size &) const = default;
};

struct DisplayInfo {
  // Points (pixels at 100% scaling) and native pixels.
  double width = 0;
  double height = 0;
  int pixelWidth = 0;
  int pixelHeight = 0;
};

// The viewer's limits; one left out is up to the publisher.
struct Quality {
  std::optional<double> maxBitrate;
  std::optional<int> maxShortSide;
  std::optional<int> scale;
  bool operator==(const Quality &) const = default;
};

// The capture size: the display's aspect ratio fitted to the viewer's screen, 3840×2160 and the
// viewer's chosen resolution, never above native pixels, even sides.
Size FitDisplaySize(int pixelWidth, int pixelHeight, std::optional<Size> viewport, std::optional<int> maxShortSide);
// The viewer screen a capture is fitted to, if any: 2x asks for full detail, the LAN gets it too.
std::optional<Size> CaptureViewport(std::optional<Link> link, std::optional<Size> viewport, std::optional<int> scale);
// The display as captured at scale: at 1x its pixels are its points.
DisplayInfo AtDensity(DisplayInfo display, std::optional<int> scale);

enum class QualityChange { None, Retune, Reopen };
// What new limits ask of the running desktop: its size is set when capture opens, its bitrate not.
QualityChange DisplayQualityChange(const Quality &previous, const Quality &next);

// Classifies the selected ICE pair from its candidate lines ("a=candidate:… <address> <port> typ
// <type>"): relay through TURN, the LAN when both ends are RFC 1918, link-local or ULA.
std::optional<Link> ClassifyLink(const std::string &local, const std::string &remote);

}  // namespace lobe::stream
