#include "common/SerialQueue.h"

#include <future>

namespace lobe {

SerialQueue::SerialQueue() {
  thread_ = std::thread([this] { Run(); });
}

SerialQueue::~SerialQueue() { Shutdown(); }

void SerialQueue::Post(Task task) { PostAfter(std::chrono::milliseconds(0), std::move(task)); }

uint64_t SerialQueue::PostAfter(std::chrono::milliseconds delay, Task task) {
  std::lock_guard<std::mutex> lock(mutex_);
  if (stopping_) return 0;
  uint64_t id = nextId_++;
  auto when = Clock::now() + delay;
  tasks_.emplace(std::make_pair(when, id), std::move(task));
  due_[id] = when;
  wake_.notify_one();
  return id;
}

void SerialQueue::Cancel(uint64_t id) {
  std::lock_guard<std::mutex> lock(mutex_);
  auto it = due_.find(id);
  if (it == due_.end()) return;
  tasks_.erase(std::make_pair(it->second, id));
  due_.erase(it);
}

bool SerialQueue::IsCurrent() const { return std::this_thread::get_id() == thread_.get_id(); }

void SerialQueue::Sync(const Task &task) {
  if (IsCurrent()) {
    task();
    return;
  }
  std::promise<void> done;
  auto future = done.get_future();
  bool posted = false;
  {
    std::lock_guard<std::mutex> lock(mutex_);
    if (!stopping_) {
      uint64_t id = nextId_++;
      auto when = Clock::now();
      tasks_.emplace(std::make_pair(when, id), [&] {
        task();
        done.set_value();
      });
      due_[id] = when;
      wake_.notify_one();
      posted = true;
    }
  }
  if (posted) future.wait();
}

void SerialQueue::Shutdown() {
  {
    std::lock_guard<std::mutex> lock(mutex_);
    if (stopping_ && !thread_.joinable()) return;
    stopping_ = true;
    tasks_.clear();
    due_.clear();
    wake_.notify_one();
  }
  if (thread_.joinable() && !IsCurrent()) thread_.join();
}

void SerialQueue::Run() {
  std::unique_lock<std::mutex> lock(mutex_);
  for (;;) {
    if (stopping_) return;
    if (tasks_.empty()) {
      wake_.wait(lock);
      continue;
    }
    auto first = tasks_.begin();
    if (first->first.first > Clock::now()) {
      wake_.wait_until(lock, first->first.first);
      continue;
    }
    Task task = std::move(first->second);
    due_.erase(first->first.second);
    tasks_.erase(first);
    lock.unlock();
    task();
    lock.lock();
  }
}

}  // namespace lobe
