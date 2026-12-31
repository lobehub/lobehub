#pragma once

#include <chrono>
#include <condition_variable>
#include <functional>
#include <mutex>
#include <nlohmann/json.hpp>
#include <optional>
#include <set>
#include <string>
#include <thread>

#include "stream/Desktop.h"

namespace lobe::stream {

// Sends the pointer's shape to the viewer when it changes, as host/cursorWatch.ts does: the image
// the first time a shape is seen in the session, only its id after that, and the current shape
// again for a new capture, whose width in points the viewer scales it by.
class CursorWatch {
 public:
  CursorWatch(std::function<std::optional<CursorShape>()> read, std::function<void(const nlohmann::json &)> send,
              std::chrono::milliseconds interval = std::chrono::milliseconds(50));
  ~CursorWatch();
  void Watch(double sourceWidth);
  void Stop();

 private:
  void Check();
  void Run();

  std::function<std::optional<CursorShape>()> read_;
  std::function<void(const nlohmann::json &)> send_;
  std::chrono::milliseconds interval_;
  std::mutex mutex_;
  std::condition_variable wake_;
  std::optional<std::string> current_;
  std::set<std::string> sent_;
  double sourceWidth_ = 0;
  bool running_ = false;
  std::thread thread_;
};

}  // namespace lobe::stream
