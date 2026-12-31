#include "stream/FileReceiver.h"

#include <cmath>
#include <nlohmann/json.hpp>

namespace lobe::stream {

using nlohmann::json;

namespace files {
namespace {

constexpr size_t kMaxNameBytes = 240;
constexpr size_t kMaxExtensionBytes = 20;

// Bytes in the UTF-8 sequence that starts with `lead`; 1 for a stray continuation byte.
size_t SequenceLength(unsigned char lead) {
  if (lead >= 0xF0) return 4;
  if (lead >= 0xE0) return 3;
  if (lead >= 0xC0) return 2;
  return 1;
}

std::string Lower(std::string text) {
  for (char &c : text)
    if (c >= 'A' && c <= 'Z') c = static_cast<char>(c - 'A' + 'a');
  return text;
}

// CON, PRN, AUX, NUL, COM0-9 and LPT0-9 name devices, with any extension.
bool DeviceName(const std::string &name) {
  std::string stem = Lower(name.substr(0, name.find('.')));
  while (!stem.empty() && stem.back() == ' ') stem.pop_back();
  if (stem == "con" || stem == "prn" || stem == "aux" || stem == "nul") return true;
  return stem.size() == 4 && (stem.rfind("com", 0) == 0 || stem.rfind("lpt", 0) == 0) && stem[3] >= '0' && stem[3] <= '9';
}

bool Space(char c) { return c == ' ' || c == '\t' || c == '\n' || c == '\r' || c == '\v' || c == '\f'; }

// Where the extension starts, as path.extname has it: the last dot, unless the name starts with it.
size_t ExtensionAt(const std::string &name) {
  size_t dot = name.rfind('.');
  return dot == std::string::npos || dot == 0 ? name.size() : dot;
}

}  // namespace

std::string SafeFileName(const std::string &name) {
  std::string flat;
  for (char c : name) {
    auto byte = static_cast<unsigned char>(c);
    bool reserved = c == '/' || c == '\\' || c == ':' || c == '*' || c == '?' || c == '"' || c == '<' || c == '>' || c == '|';
    flat.push_back(reserved || byte < 0x20 || byte == 0x7F ? '_' : c);
  }
  size_t start = 0;
  while (start < flat.size() && Space(flat[start])) start++;
  flat.erase(0, start);
  // Windows drops trailing dots and spaces itself, so a name ending in them would not be the one saved.
  while (!flat.empty() && (Space(flat.back()) || flat.back() == '.')) flat.pop_back();
  if (flat.empty()) return "file";
  if (DeviceName(flat)) flat.insert(0, "_");
  if (flat.size() <= kMaxNameBytes) return flat;
  size_t at = ExtensionAt(flat);
  std::string extension = flat.substr(at);
  if (extension.size() > kMaxExtensionBytes) extension = Utf16Prefix(extension, kMaxExtensionBytes);
  std::string stem = flat.substr(0, at);
  // Whole characters only: drop the last one until it fits.
  while (!stem.empty() && stem.size() + extension.size() > kMaxNameBytes) {
    size_t last = stem.size() - 1;
    while (last > 0 && (static_cast<unsigned char>(stem[last]) & 0xC0) == 0x80) last--;
    stem.erase(last);
  }
  return stem + extension;
}

std::string Numbered(const std::string &safeName, int attempt) {
  if (attempt <= 1) return safeName;
  size_t at = ExtensionAt(safeName);
  return safeName.substr(0, at) + " " + std::to_string(attempt) + safeName.substr(at);
}

std::string Utf16Prefix(const std::string &text, size_t units) {
  size_t used = 0;
  size_t at = 0;
  while (at < text.size()) {
    size_t length = SequenceLength(static_cast<unsigned char>(text[at]));
    size_t needed = length == 4 ? 2 : 1;
    if (used + needed > units || at + length > text.size()) break;
    used += needed;
    at += length;
  }
  return text.substr(0, at);
}

}  // namespace files

namespace {

constexpr size_t kMaxNameUnits = 1024;
constexpr size_t kMaxAppUnits = 256;
constexpr size_t kMaxErrorUnits = 500;
constexpr int kMaxNameAttempts = 1000;

size_t Utf16Length(const std::string &text) {
  size_t units = 0;
  for (size_t at = 0; at < text.size();) {
    size_t length = files::SequenceLength(static_cast<unsigned char>(text[at]));
    units += length == 4 ? 2 : 1;
    at += length;
  }
  return units;
}

// A count as zod checks it: a finite, non-negative integer (3.0 included), up to 2^53 - 1.
std::optional<int64_t> Count(const json &value) {
  if (!value.is_number()) return std::nullopt;
  if (value.is_number_unsigned()) {
    uint64_t number = value.get<uint64_t>();
    return number <= 9007199254740991ull ? std::optional<int64_t>(static_cast<int64_t>(number)) : std::nullopt;
  }
  if (value.is_number_integer()) {
    int64_t number = value.get<int64_t>();
    return number >= 0 && number <= 9007199254740991ll ? std::optional<int64_t>(number) : std::nullopt;
  }
  double number = value.get<double>();
  if (!std::isfinite(number) || number < 0 || std::floor(number) != number || number > 9007199254740991.0) return std::nullopt;
  return static_cast<int64_t>(number);
}

std::optional<int64_t> CountAt(const json &object, const char *key) {
  auto found = object.find(key);
  return found == object.end() ? std::nullopt : Count(*found);
}

std::optional<double> UnitAt(const json &object, const char *key) {
  auto found = object.find(key);
  if (found == object.end() || !found->is_number()) return std::nullopt;
  double number = found->get<double>();
  if (!std::isfinite(number) || number < 0 || number > 1) return std::nullopt;
  return number;
}

std::string Dump(const json &message) { return message.dump(-1, ' ', false, json::error_handler_t::replace); }

}  // namespace

void FileReceiver::Shared::Send(const std::string &text) {
  std::lock_guard<std::mutex> lock(mutex);
  if (!closed && send) send(text);
}

FileReceiver::FileReceiver(Deps deps) : deps_(std::move(deps)) { shared_->send = deps_.send; }

FileReceiver::~FileReceiver() { Close(); }

void FileReceiver::OnMessage(const uint8_t *data, size_t size, bool binary) {
  queue_.Post([this, bytes = std::vector<uint8_t>(data, data + size), binary] { Handle(bytes, binary); });
}

void FileReceiver::Close() {
  queue_.Sync([this] {
    if (closed_) return;
    closed_ = true;
    {
      std::lock_guard<std::mutex> lock(shared_->mutex);
      shared_->closed = true;
    }
    current_.reset();
  });
  queue_.Shutdown();
}

void FileReceiver::Handle(const std::vector<uint8_t> &data, bool binary) {
  if (closed_) return;
  if (binary) {
    Write(data);
    return;
  }
  json message = json::parse(data.begin(), data.end(), nullptr, false);
  if (!message.is_object()) return;
  auto t = message.find("t");
  if (t == message.end() || !t->is_string()) return;
  const std::string type = t->get<std::string>();
  if (type == "offer") {
    auto id = CountAt(message, "id");
    auto size = CountAt(message, "size");
    auto name = message.find("name");
    if (!id || !size || name == message.end() || !name->is_string()) return;
    std::string text = name->get<std::string>();
    size_t units = Utf16Length(text);
    if (units < 1 || units > kMaxNameUnits) return;
    std::optional<int64_t> batch;
    if (message.contains("batch")) {
      batch = CountAt(message, "batch");
      if (!batch) return;
    }
    Accept(batch, *id, text, *size);
  } else if (type == "cancel") {
    auto id = CountAt(message, "id");
    if (id && current_ && current_->id == *id) current_.reset();
  } else if (type == "reveal") {
    auto id = CountAt(message, "id");
    if (!id || !deps_.allowed()) return;
    auto saved = saved_.find(*id);
    if (saved != saved_.end()) deps_.host->Reveal(saved->second);
  } else if (type == "place") {
    auto batch = CountAt(message, "batch");
    auto x = UnitAt(message, "x");
    auto y = UnitAt(message, "y");
    if (!batch || !x || !y) return;
    bool forWindow = false;
    if (message.contains("windowId")) {
      auto window = CountAt(message, "windowId");
      if (!window || *window < 1 || *window > 0xFFFFFFFFll) return;
      forWindow = true;
    }
    Place(*batch, *x, *y, forWindow);
  }
}

void FileReceiver::Accept(std::optional<int64_t> batch, int64_t id, const std::string &name, int64_t size) {
  current_.reset();
  if (!deps_.allowed()) {
    Reply(Dump({{"code", "not_allowed"}, {"id", id}, {"message", ""}, {"t", "error"}}));
    return;
  }
  auto limit = deps_.maxBytes ? deps_.maxBytes() : std::nullopt;
  if (limit && size > *limit) {
    Reply(Dump({{"code", "too_large_for_relay"}, {"id", id}, {"message", std::to_string(*limit)}, {"t", "error"}}));
    return;
  }
  FileError error;
  auto file = deps_.host->CreatePartial(error);
  if (!file) {
    Fail(id, error);
    return;
  }
  current_ = Incoming{batch, id, name, size, 0, std::move(file)};
  Reply(Dump({{"id", id}, {"t", "accept"}}));
  if (size == 0) Finish();
}

void FileReceiver::Write(const std::vector<uint8_t> &bytes) {
  // What was on its way when a file failed or was cancelled still arrives.
  if (!current_) return;
  FileError error;
  if (current_->received + static_cast<int64_t>(bytes.size()) > current_->size) {
    error.message = "More bytes than announced";
    Fail(current_->id, error);
    return;
  }
  if (!current_->file->Write(bytes.data(), bytes.size(), error)) {
    Fail(current_->id, error);
    return;
  }
  current_->received += static_cast<int64_t>(bytes.size());
  Reply(Dump({{"id", current_->id}, {"received", current_->received}, {"t", "ack"}}));
  if (current_->received == current_->size) Finish();
}

void FileReceiver::Finish() {
  Incoming incoming = std::move(*current_);
  current_.reset();
  std::string safe = files::SafeFileName(incoming.name);
  FileError error;
  std::string path;
  for (int attempt = 1; attempt <= kMaxNameAttempts; attempt++) {
    std::string name = files::Numbered(safe, attempt);
    bool taken = false;
    if (incoming.file->Keep(name, path, taken, error)) {
      saved_[incoming.id] = path;
      if (incoming.batch) batches_[*incoming.batch].push_back(path);
      Reply(Dump({{"id", incoming.id}, {"name", files::Utf16Prefix(name, kMaxNameUnits)}, {"t", "done"}}));
      return;
    }
    if (!taken) break;
    if (attempt == kMaxNameAttempts) error.message = "Too many files named " + safe;
  }
  // The partial file goes with `incoming`.
  Fail(incoming.id, error);
}

void FileReceiver::Place(int64_t batch, double x, double y, bool forWindow) {
  std::vector<std::string> paths;
  if (auto found = batches_.find(batch); found != batches_.end()) {
    paths = std::move(found->second);
    batches_.erase(found);
  }
  // Dropping acts on the PC's apps as a mouse would, so only for a viewer still at its desktop; no
  // single window is streamed from Windows for a point of it to mean anything.
  if (paths.empty() || forWindow || !deps_.allowed()) {
    Reply(Dump({{"batch", batch}, {"dropped", false}, {"t", "placed"}}));
    return;
  }
  auto shared = shared_;
  deps_.host->Place(std::move(paths), x, y, [shared, batch](DropOutcome outcome) {
    json placed = {{"batch", batch}, {"dropped", outcome.dropped}, {"t", "placed"}};
    if (outcome.app && !outcome.app->empty()) placed["app"] = files::Utf16Prefix(*outcome.app, kMaxAppUnits);
    shared->Send(Dump(placed));
  });
}

void FileReceiver::Fail(int64_t id, const FileError &error) {
  current_.reset();
  Reply(Dump({{"code", error.denied ? "downloads_denied" : "write_failed"},
              {"id", id},
              {"message", files::Utf16Prefix(error.message, kMaxErrorUnits)},
              {"t", "error"}}));
}

void FileReceiver::Reply(const std::string &text) { shared_->Send(text); }

}  // namespace lobe::stream
