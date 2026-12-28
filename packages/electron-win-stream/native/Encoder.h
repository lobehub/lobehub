#pragma once

#include <d3d11.h>
#include <wrl/client.h>

#include <cstdint>
#include <functional>
#include <memory>
#include <string>
#include <vector>

namespace lobe {

struct EncoderConfig {
  int width = 0;
  int height = 0;
  int frameRate = 60;
  uint32_t bitrate = 8'000'000;
};

struct EncodedOutput {
  std::vector<uint8_t> annexB;
  bool key = false;
  double captureUs = 0;
  double encodedUs = 0;
};

using EncodedSink = std::function<void(EncodedOutput &&)>;

// An H.264 encoder taking NV12 textures. Encode() is called from one thread at a time; output goes
// to the sink, from that thread or the encoder's own.
class Encoder {
 public:
  virtual ~Encoder() = default;
  // False when the encoder could not take the frame (it is busy): the caller drops or retries it.
  virtual bool Encode(ID3D11Texture2D *nv12, double captureUs) = 0;
  virtual void RequestKeyframe() = 0;
  virtual void SetBitrate(uint32_t bitrate) = 0;
  // Frames handed to Encode() that produced output so far.
  virtual uint64_t outputs() const = 0;
  virtual uint64_t inputs() const = 0;
  // When the last output came, 0 before the first (NowUs()).
  virtual double lastOutputUs() const = 0;
  // The encoder reported an error or keeps refusing frames: it will produce nothing more.
  virtual bool failed() const = 0;
  virtual const std::string &name() const = 0;
  virtual bool hardware() const = 0;
};

// The hardware H.264 encoders (MFTs) on this PC, best first, and the adapter each runs on.
struct HardwareEncoderInfo {
  std::string name;
  LUID adapter{};
  bool hasAdapter = false;
};
std::vector<HardwareEncoderInfo> ListHardwareEncoders();

// Opens hardware encoder `index` of ListHardwareEncoders() on `device`, which must be on its
// adapter; null with `error` set when it cannot be configured.
std::unique_ptr<Encoder> OpenHardwareEncoder(size_t index, ID3D11Device *device, const EncoderConfig &config,
                                             EncodedSink sink, std::string &error);

// Opens Microsoft's software H.264 encoder (ships with Windows); NV12 textures are read back.
std::unique_ptr<Encoder> OpenSoftwareEncoder(ID3D11Device *device, const EncoderConfig &config,
                                             EncodedSink sink, std::string &error);

}  // namespace lobe
