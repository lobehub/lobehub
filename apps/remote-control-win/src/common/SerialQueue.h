#pragma once

#include <chrono>
#include <condition_variable>
#include <cstdint>
#include <functional>
#include <map>
#include <mutex>
#include <thread>

namespace lobe {

// One thread running tasks in order, now or after a delay; the program's DispatchQueue. Tasks posted
// after Shutdown, or still waiting at it, never run.
class SerialQueue {
 public:
  using Task = std::function<void()>;
  using Clock = std::chrono::steady_clock;

  SerialQueue();
  SerialQueue(const SerialQueue &) = delete;
  SerialQueue &operator=(const SerialQueue &) = delete;
  ~SerialQueue();

  void Post(Task task);
  // An id for Cancel; 0 is never returned.
  uint64_t PostAfter(std::chrono::milliseconds delay, Task task);
  void Cancel(uint64_t id);
  bool IsCurrent() const;
  // Runs `task` on the queue and waits for it; runs it at once when called from the queue.
  void Sync(const Task &task);
  // Stops and joins; must not be called from the queue.
  void Shutdown();

 private:
  void Run();

  mutable std::mutex mutex_;
  std::condition_variable wake_;
  // By due time, then by id so equal times keep their order.
  std::map<std::pair<Clock::time_point, uint64_t>, Task> tasks_;
  std::map<uint64_t, Clock::time_point> due_;
  uint64_t nextId_ = 1;
  bool stopping_ = false;
  std::thread thread_;
};

}  // namespace lobe
