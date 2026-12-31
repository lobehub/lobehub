#pragma once

#include <cstdint>
#include <functional>
#include <map>
#include <memory>
#include <mutex>
#include <optional>
#include <string>
#include <vector>

#include "common/SerialQueue.h"

namespace lobe::stream {

struct FileError {
  // The folder refused it (access denied): the viewer says so rather than "could not save".
  bool denied = false;
  std::string message;
};

// A dropped file being written under a hidden name of its own until it is whole. One that goes away
// without being kept is removed.
class PartialFile {
 public:
  virtual ~PartialFile() = default;
  virtual bool Write(const uint8_t *data, size_t size, FileError &error) = 0;
  // Gives it `name` in its folder, never replacing a file: false with `taken` set when that name
  // exists. `path` is where it is now (UTF-8).
  virtual bool Keep(const std::string &name, std::string &path, bool &taken, FileError &error) = 0;
};

struct DropOutcome {
  bool dropped = false;
  // What was under the point, when the PC could tell.
  std::optional<std::string> app;
};

// 0..1 of the streamed picture.
struct PictureRect {
  double x = 0;
  double y = 0;
  double width = 0;
  double height = 0;
};

// The `drop-target` answer: the window files let go at a point would land in, absent over the desktop.
struct DropTarget {
  bool droppable = false;
  std::optional<std::string> app;
  std::optional<PictureRect> rect;
};

// Where dropped files are saved on this PC and how they reach its apps. Points are 0..1 of the
// primary display, as for input. Any thread.
class FileHost {
 public:
  virtual ~FileHost() = default;
  // Null with `error` set when the folder cannot be written.
  virtual std::unique_ptr<PartialFile> CreatePartial(FileError &error) = 0;
  virtual DropTarget TargetAt(double x, double y) = 0;
  // Drops saved files into whatever is at the point, as a person dragging them there would;
  // `done` once, on any thread.
  virtual void Place(std::vector<std::string> paths, double x, double y, std::function<void(DropOutcome)> done) = 0;
  // Shows a saved file in its folder.
  virtual void Reveal(const std::string &path) = 0;
};

namespace files {

// A name Windows can save under: no separators, wildcards or control characters, no trailing dots
// or spaces, no device name (CON, NUL, COM1...), at most 240 UTF-8 bytes (files/downloads.ts).
std::string SafeFileName(const std::string &name);
// "name 2.ext" for a name already taken; attempt 1 is the name itself.
std::string Numbered(const std::string &safeName, int attempt);
// The longest prefix of `text` of at most `units` UTF-16 units, cut between characters.
std::string Utf16Prefix(const std::string &text, size_t units);

}  // namespace files

// The files channel of one session, as files/receiver.ts FileReceiver (and StreamPublisher/Files in
// the native Mac publisher) runs it: the viewer offers one file at a time as JSON, then sends exactly
// `size` bytes once it was accepted. A file is hidden until it is whole and never replaces another.
// Files dropped together are placed together once the viewer names their batch. `allowed` says
// whether the desktop is shown to this viewer now: nothing is saved, placed or revealed while it is
// not. Messages are handled in order on a thread of its own; `send` is called from it, or from
// wherever a drop finishes.
class FileReceiver {
 public:
  struct Deps {
    FileHost *host = nullptr;
    std::function<bool()> allowed;
    // The largest file the session may take now (the relay's limit), or nothing for any size.
    std::function<std::optional<int64_t>()> maxBytes;
    std::function<void(const std::string &json)> send;
  };

  explicit FileReceiver(Deps deps);
  ~FileReceiver();

  // One message at a time, from any one thread.
  void OnMessage(const uint8_t *data, size_t size, bool binary);
  // The partial file is gone when it returns, and nothing is sent after it.
  void Close();

 private:
  struct Incoming {
    std::optional<int64_t> batch;
    int64_t id = 0;
    std::string name;
    int64_t size = 0;
    int64_t received = 0;
    std::unique_ptr<PartialFile> file;
  };
  // What a drop that finishes after the session ended may still reach.
  struct Shared {
    std::mutex mutex;
    bool closed = false;
    std::function<void(const std::string &)> send;
    void Send(const std::string &json);
  };

  void Handle(const std::vector<uint8_t> &data, bool binary);
  void Accept(std::optional<int64_t> batch, int64_t id, const std::string &name, int64_t size);
  void Write(const std::vector<uint8_t> &bytes);
  void Finish();
  void Place(int64_t batch, double x, double y, bool forWindow);
  void Fail(int64_t id, const FileError &error);
  void Reply(const std::string &json);

  Deps deps_;
  std::shared_ptr<Shared> shared_ = std::make_shared<Shared>();
  std::optional<Incoming> current_;
  std::map<int64_t, std::string> saved_;
  std::map<int64_t, std::vector<std::string>> batches_;
  bool closed_ = false;
  SerialQueue queue_;
};

}  // namespace lobe::stream
