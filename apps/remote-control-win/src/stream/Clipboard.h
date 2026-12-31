#pragma once

#include <chrono>
#include <condition_variable>
#include <cstdint>
#include <functional>
#include <mutex>
#include <optional>
#include <string>
#include <thread>
#include <vector>

namespace lobe::stream {

// What clipboard sync carries: text as UTF-8 ("text/plain") or a picture as PNG ("image/png").
struct ClipboardContent {
  std::string mime;
  std::vector<uint8_t> bytes;
  bool operator==(const ClipboardContent &) const = default;
};

// The PC's clipboard as sync uses it (clipboard/sync.ts SyncPasteboard). Any thread.
class Pasteboard {
 public:
  virtual ~Pasteboard() = default;
  // Grows with every change, whoever made it.
  virtual uint64_t ChangeCount() = 0;
  // Nothing when it holds nothing that may be passed on: empty, another kind, or marked private
  // (password managers mark what they copy so that it stays on the PC).
  virtual std::optional<ClipboardContent> Read() = 0;
  // False with `error` set when the clipboard would not take it.
  virtual bool Write(const ClipboardContent &content, std::string &error) = 0;
};

namespace clipboard {

constexpr size_t kMaxBytes = 10 * 1024 * 1024;
// Small enough for any SCTP peer's maximum message size.
constexpr size_t kChunkBytes = 16 * 1024;

// One message on the clipboard channel: JSON text, or a chunk of contents.
struct Wire {
  std::vector<uint8_t> data;
  bool binary = false;
};

// The channel messages that carry `content` as transfer `id`: a JSON header, then its bytes in chunks.
std::vector<Wire> EncodeContent(int64_t id, const ClipboardContent &content, std::optional<int64_t> visit = std::nullopt);

}  // namespace clipboard

// The clipboard channel of one session, as clipboard/endpoints.ts ClipboardServer and sync.ts
// PublisherClipboardSync run it on a Mac (and StreamPublisher/Clipboard in the native publisher):
// puts what the viewer sends on the PC's clipboard and sends the PC's back when asked; nothing moves
// on its own unless the viewer switched sync on, and then only what is copied on the PC during that
// visit, checked every `interval`. `allowed` says whether the desktop is shown to this viewer now;
// nothing is read or written while it is not. The peer's input is never trusted: anything malformed
// is dropped. Messages come in on any one thread at a time; `send` is called from that thread or the
// sync thread.
class ClipboardServer {
 public:
  // `writeOnly` is for a guest: what it sends is put here to be pasted, and nothing copied here goes to it.
  ClipboardServer(Pasteboard *pasteboard, std::function<bool()> allowed, std::function<void(clipboard::Wire)> send,
                  std::chrono::milliseconds interval = std::chrono::milliseconds(250), bool writeOnly = false);
  ~ClipboardServer();

  void OnMessage(const uint8_t *data, size_t size, bool binary);
  // Stops sync; nothing is sent after it returns.
  void Close();

 private:
  struct Pending {
    std::vector<uint8_t> buffer;
    size_t size = 0;
    int64_t id = 0;
    std::string mime;
    std::optional<int64_t> visit;
  };

  void OnText(const std::string &text);
  void Complete();
  void Read(int64_t id);
  void Write(int64_t id, const ClipboardContent &content, bool bySync);
  void SetSync(int64_t id, bool active, int64_t visit);
  void Check();
  void StopPolling();
  void Run();
  void Reply(int64_t id, const char *type);
  void ReplyError(int64_t id, const std::string &message);

  Pasteboard *pasteboard_;
  std::function<bool()> allowed_;
  std::function<void(clipboard::Wire)> send_;
  std::chrono::milliseconds interval_;
  bool writeOnly_;
  std::optional<Pending> pending_;
  // Sync's state, shared with its thread.
  std::mutex mutex_;
  std::condition_variable wake_;
  bool polling_ = false;
  bool closed_ = false;
  uint64_t seen_ = 0;
  int64_t visit_ = 0;
  int64_t nextId_ = 1;
  std::thread thread_;
};

}  // namespace lobe::stream
