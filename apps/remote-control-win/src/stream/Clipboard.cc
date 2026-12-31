#include "stream/Clipboard.h"

#include <cmath>
#include <nlohmann/json.hpp>

namespace lobe::stream {

using nlohmann::json;

namespace clipboard {

namespace {

Wire Text(const json &message) {
  std::string text = message.dump(-1, ' ', false, json::error_handler_t::replace);
  return {std::vector<uint8_t>(text.begin(), text.end()), false};
}

}  // namespace

std::vector<Wire> EncodeContent(int64_t id, const ClipboardContent &content, std::optional<int64_t> visit) {
  json header = {{"id", id}, {"mime", content.mime}, {"size", content.bytes.size()}, {"t", "data"}};
  if (visit) header["visit"] = *visit;
  std::vector<Wire> wires{Text(header)};
  for (size_t offset = 0; offset < content.bytes.size(); offset += kChunkBytes) {
    size_t end = std::min(offset + kChunkBytes, content.bytes.size());
    wires.push_back({std::vector<uint8_t>(content.bytes.begin() + static_cast<ptrdiff_t>(offset),
                                          content.bytes.begin() + static_cast<ptrdiff_t>(end)),
                     true});
  }
  return wires;
}

}  // namespace clipboard

namespace {

constexpr size_t kMaxErrorLength = 500;

// A count as zod checks it: a finite, non-negative integer (3.0 included).
std::optional<int64_t> Count(const json &object, const char *key) {
  auto found = object.find(key);
  if (found == object.end() || !found->is_number()) return std::nullopt;
  if (found->is_number_unsigned()) {
    uint64_t value = found->get<uint64_t>();
    return value <= 9007199254740991ull ? std::optional<int64_t>(static_cast<int64_t>(value)) : std::nullopt;
  }
  if (found->is_number_integer()) {
    int64_t value = found->get<int64_t>();
    return value >= 0 ? std::optional<int64_t>(value) : std::nullopt;
  }
  double value = found->get<double>();
  if (!std::isfinite(value) || value < 0 || std::floor(value) != value || value > 9007199254740991.0) return std::nullopt;
  return static_cast<int64_t>(value);
}

bool KnownMime(const std::string &mime) { return mime == "text/plain" || mime == "image/png"; }

}  // namespace

ClipboardServer::ClipboardServer(Pasteboard *pasteboard, std::function<bool()> allowed,
                                 std::function<void(clipboard::Wire)> send, std::chrono::milliseconds interval, bool writeOnly)
    : pasteboard_(pasteboard), allowed_(std::move(allowed)), send_(std::move(send)), interval_(interval), writeOnly_(writeOnly) {}

ClipboardServer::~ClipboardServer() { Close(); }

void ClipboardServer::Close() {
  {
    std::lock_guard<std::mutex> lock(mutex_);
    closed_ = true;
  }
  StopPolling();
}

void ClipboardServer::OnMessage(const uint8_t *data, size_t size, bool binary) {
  {
    std::lock_guard<std::mutex> lock(mutex_);
    if (closed_) return;
  }
  if (!binary) {
    OnText(std::string(reinterpret_cast<const char *>(data), size));
    return;
  }
  // Bytes without a header, or more than it announced: the transfer is dropped.
  if (!pending_) return;
  if (pending_->buffer.size() + size > pending_->size) {
    pending_.reset();
    return;
  }
  pending_->buffer.insert(pending_->buffer.end(), data, data + size);
  Complete();
}

void ClipboardServer::OnText(const std::string &text) {
  json message = json::parse(text, nullptr, false);
  if (!message.is_object() || !message.contains("t") || !message["t"].is_string()) return;
  auto id = Count(message, "id");
  if (!id) return;
  std::string type = message["t"].get<std::string>();
  if (writeOnly_ && (type == "get" || type == "sync")) {
    ReplyError(*id, "The clipboard of this PC was not shared with you.");
  } else if (type == "get") {
    Read(*id);
  } else if (type == "sync") {
    auto visit = Count(message, "visit");
    auto active = message.find("active");
    if (!visit || active == message.end() || !active->is_boolean()) return;
    SetSync(*id, active->get<bool>(), *visit);
  } else if (type == "data") {
    auto size = Count(message, "size");
    auto mime = message.find("mime");
    if (!size || *size > static_cast<int64_t>(clipboard::kMaxBytes) || mime == message.end() || !mime->is_string() ||
        !KnownMime(mime->get<std::string>()))
      return;
    std::optional<int64_t> visit;
    if (message.contains("visit") && !message["visit"].is_null()) {
      visit = Count(message, "visit");
      if (!visit) return;
    }
    // A transfer that starts before the last one ended: both are dropped.
    if (pending_) {
      pending_.reset();
      return;
    }
    Pending next;
    next.size = static_cast<size_t>(*size);
    next.buffer.reserve(next.size);
    next.id = *id;
    next.mime = mime->get<std::string>();
    next.visit = visit;
    pending_ = std::move(next);
    Complete();
  }
  // The rest (ok, empty, too-large, error) answer what this end sends, which asks nothing back.
}

void ClipboardServer::Complete() {
  if (!pending_ || pending_->buffer.size() < pending_->size) return;
  Pending done = std::move(*pending_);
  pending_.reset();
  Write(done.id, ClipboardContent{done.mime, std::move(done.buffer)}, done.visit.has_value());
}

void ClipboardServer::Read(int64_t id) {
  if (!pasteboard_ || !allowed_()) {
    ReplyError(id, "Nothing is being streamed yet.");
    return;
  }
  auto content = pasteboard_->Read();
  if (!content) {
    Reply(id, "empty");
    return;
  }
  if (content->bytes.size() > clipboard::kMaxBytes) {
    ReplyError(id, "Clipboard contents over 10 MB cannot be sent.");
    return;
  }
  for (auto &wire : clipboard::EncodeContent(id, *content)) send_(std::move(wire));
}

void ClipboardServer::Write(int64_t id, const ClipboardContent &content, bool bySync) {
  if (!pasteboard_ || !allowed_()) {
    ReplyError(id, bySync ? "Only the clipboard of a desktop is synced." : "Nothing is being streamed yet.");
    return;
  }
  std::string error;
  if (!pasteboard_->Write(content, error)) {
    ReplyError(id, error.empty() ? "The clipboard did not take these contents." : error);
    return;
  }
  if (bySync) {
    // What sync put there is not sent back.
    std::lock_guard<std::mutex> lock(mutex_);
    seen_ = pasteboard_->ChangeCount();
  }
  Reply(id, "ok");
}

void ClipboardServer::SetSync(int64_t id, bool active, int64_t visit) {
  if (!pasteboard_) {
    ReplyError(id, "This PC's clipboard cannot be read.");
    return;
  }
  if (!active) {
    bool wasPolling;
    {
      std::lock_guard<std::mutex> lock(mutex_);
      wasPolling = polling_;
    }
    // Something copied right before leaving is what the viewer left with.
    if (wasPolling) Check();
    StopPolling();
    Reply(id, "ok");
    return;
  }
  {
    std::lock_guard<std::mutex> lock(mutex_);
    visit_ = visit;
    if (!polling_ && !closed_) {
      // What was copied before the visit stays on the PC.
      seen_ = pasteboard_->ChangeCount();
      polling_ = true;
      if (thread_.joinable()) thread_.join();
      thread_ = std::thread([this] { Run(); });
    }
  }
  Reply(id, "ok");
}

void ClipboardServer::Run() {
  std::unique_lock<std::mutex> lock(mutex_);
  while (polling_ && !closed_) {
    wake_.wait_for(lock, interval_, [this] { return !polling_ || closed_; });
    if (!polling_ || closed_) break;
    lock.unlock();
    Check();
    lock.lock();
  }
}

void ClipboardServer::Check() {
  uint64_t count = pasteboard_->ChangeCount();
  int64_t id, visit;
  {
    std::lock_guard<std::mutex> lock(mutex_);
    if (closed_ || count == seen_) return;
    seen_ = count;
    if (!allowed_()) return;
    id = nextId_++;
    visit = visit_;
  }
  auto content = pasteboard_->Read();
  if (!content) return;
  if (content->bytes.size() > clipboard::kMaxBytes) {
    send_(clipboard::Wire{[&] {
                            std::string text = json{{"id", id}, {"t", "too-large"}, {"visit", visit}}.dump();
                            return std::vector<uint8_t>(text.begin(), text.end());
                          }(),
                          false});
    return;
  }
  for (auto &wire : clipboard::EncodeContent(id, *content, visit)) send_(std::move(wire));
}

void ClipboardServer::StopPolling() {
  {
    std::lock_guard<std::mutex> lock(mutex_);
    polling_ = false;
  }
  wake_.notify_all();
  if (thread_.joinable() && thread_.get_id() != std::this_thread::get_id()) thread_.join();
}

void ClipboardServer::Reply(int64_t id, const char *type) {
  std::string text = json{{"id", id}, {"t", type}}.dump();
  send_({std::vector<uint8_t>(text.begin(), text.end()), false});
}

void ClipboardServer::ReplyError(int64_t id, const std::string &message) {
  std::string text = json{{"id", id}, {"message", message.substr(0, kMaxErrorLength)}, {"t", "error"}}.dump(
      -1, ' ', false, json::error_handler_t::replace);
  send_({std::vector<uint8_t>(text.begin(), text.end()), false});
}

}  // namespace lobe::stream
