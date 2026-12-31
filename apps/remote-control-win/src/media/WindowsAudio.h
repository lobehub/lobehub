#pragma once

#include <atomic>
#include <memory>
#include <string>
#include <thread>

#include "stream/Desktop.h"

namespace lobe::media {

// The sound this PC plays, as the person at it hears it: WASAPI loopback of the default output,
// encoded to Opus as the Mac publisher sends it (48 kHz stereo, 20 ms packets, 64 kbps, low delay).
// A packet goes out every 20 ms whether anything plays or not, silence included, so the viewer's
// playback keeps its rhythm; a change of output (headphones plugged in) is followed.
class WindowsAudio : public stream::AudioCapture {
 public:
  // Null with `error` set when no Opus encoder could be made.
  static std::unique_ptr<WindowsAudio> Open(stream::AudioPackets packets, std::string &error);
  ~WindowsAudio() override;
  void Close() override;

 private:
  explicit WindowsAudio(stream::AudioPackets packets);
  void Run();

  stream::AudioPackets packets_;
  std::atomic<bool> stop_{false};
  void *encoder_ = nullptr;
  std::thread thread_;
};

}  // namespace lobe::media
