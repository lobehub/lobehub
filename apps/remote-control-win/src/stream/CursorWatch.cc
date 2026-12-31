#include "stream/CursorWatch.h"

namespace lobe::stream {

CursorWatch::CursorWatch(std::function<std::optional<CursorShape>()> read, std::function<void(const nlohmann::json &)> send,
                         std::chrono::milliseconds interval)
    : read_(std::move(read)), send_(std::move(send)), interval_(interval) {}

CursorWatch::~CursorWatch() { Stop(); }

void CursorWatch::Watch(double sourceWidth) {
  {
    std::lock_guard<std::mutex> lock(mutex_);
    sourceWidth_ = sourceWidth;
    current_.reset();
  }
  Check();
  std::lock_guard<std::mutex> lock(mutex_);
  if (running_) return;
  running_ = true;
  thread_ = std::thread([this] { Run(); });
}

void CursorWatch::Stop() {
  {
    std::lock_guard<std::mutex> lock(mutex_);
    running_ = false;
    current_.reset();
    wake_.notify_all();
  }
  if (thread_.joinable()) thread_.join();
}

void CursorWatch::Run() {
  std::unique_lock<std::mutex> lock(mutex_);
  while (running_) {
    wake_.wait_for(lock, interval_);
    if (!running_) return;
    lock.unlock();
    Check();
    lock.lock();
  }
}

void CursorWatch::Check() {
  auto shape = read_();
  std::lock_guard<std::mutex> lock(mutex_);
  if (!shape || shape->id == current_) return;
  current_ = shape->id;
  bool known = !sent_.insert(shape->id).second;
  nlohmann::json message = {{"type", "cursor"},     {"id", shape->id},     {"width", shape->width}, {"height", shape->height},
                            {"hotX", shape->hotX},  {"hotY", shape->hotY}, {"sourceWidth", sourceWidth_}};
  if (!known && !shape->pngBase64.empty()) message["png"] = shape->pngBase64;
  send_(message);
}

}  // namespace lobe::stream
