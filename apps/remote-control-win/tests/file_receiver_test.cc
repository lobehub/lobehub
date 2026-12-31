#include <gtest/gtest.h>

#include <atomic>
#include <chrono>
#include <condition_variable>
#include <map>
#include <mutex>
#include <nlohmann/json.hpp>
#include <set>
#include <string>
#include <thread>
#include <vector>

#include "stream/FileReceiver.h"

using namespace std::chrono_literals;
using nlohmann::json;
using namespace lobe::stream;

namespace {

// A folder in memory: whole files by name, and the partial files still being written.
struct FakeHost : FileHost {
  std::mutex mutex;
  std::map<std::string, std::string> files;
  std::set<int> partials;
  int nextPartial = 1;
  bool deny = false;
  bool failWrites = false;
  struct Placement {
    std::vector<std::string> paths;
    double x = 0;
    double y = 0;
  };
  std::vector<Placement> placed;
  std::vector<std::string> revealed;
  DropOutcome outcome{true, std::string("Notepad")};

  struct Partial : PartialFile {
    FakeHost *host;
    int number;
    std::string bytes;
    bool kept = false;
    Partial(FakeHost *host, int number) : host(host), number(number) {}
    ~Partial() override {
      std::lock_guard<std::mutex> lock(host->mutex);
      host->partials.erase(number);
    }
    bool Write(const uint8_t *data, size_t size, FileError &error) override {
      std::lock_guard<std::mutex> lock(host->mutex);
      if (host->failWrites) {
        error.message = "The disk is full.";
        return false;
      }
      bytes.append(reinterpret_cast<const char *>(data), size);
      return true;
    }
    bool Keep(const std::string &name, std::string &path, bool &taken, FileError &) override {
      std::lock_guard<std::mutex> lock(host->mutex);
      taken = host->files.count(name) > 0;
      if (taken) return false;
      host->files[name] = bytes;
      host->partials.erase(number);
      path = "C:\\Users\\me\\Downloads\\" + name;
      return true;
    }
  };

  std::unique_ptr<PartialFile> CreatePartial(FileError &error) override {
    std::lock_guard<std::mutex> lock(mutex);
    if (deny) {
      error.denied = true;
      error.message = "Access is denied.";
      return nullptr;
    }
    int number = nextPartial++;
    partials.insert(number);
    return std::make_unique<Partial>(this, number);
  }
  DropTarget TargetAt(double, double) override { return {true, std::nullopt, std::nullopt}; }
  void Place(std::vector<std::string> paths, double x, double y, std::function<void(DropOutcome)> done) override {
    {
      std::lock_guard<std::mutex> lock(mutex);
      placed.push_back({paths, x, y});
    }
    done(outcome);
  }
  void Reveal(const std::string &path) override {
    std::lock_guard<std::mutex> lock(mutex);
    revealed.push_back(path);
  }
  size_t PartialCount() {
    std::lock_guard<std::mutex> lock(mutex);
    return partials.size();
  }
};

struct Channel {
  FakeHost host;
  std::atomic<bool> allowed{true};
  std::optional<int64_t> limit;
  std::mutex mutex;
  std::condition_variable changed;
  std::vector<json> sent;
  FileReceiver receiver{{&host, [this] { return allowed.load(); }, [this] { return limit; },
                         [this](const std::string &text) {
                           std::lock_guard<std::mutex> lock(mutex);
                           sent.push_back(json::parse(text));
                           changed.notify_all();
                         }}};

  void Send(const json &message) {
    std::string text = message.dump();
    receiver.OnMessage(reinterpret_cast<const uint8_t *>(text.data()), text.size(), false);
  }
  void SendText(const std::string &text) { receiver.OnMessage(reinterpret_cast<const uint8_t *>(text.data()), text.size(), false); }
  void SendBytes(const std::string &bytes) {
    receiver.OnMessage(reinterpret_cast<const uint8_t *>(bytes.data()), bytes.size(), true);
  }
  // Waits for a message of type `t` (the `n`th one), and returns it.
  json WaitFor(const std::string &t, size_t n = 1) {
    std::unique_lock<std::mutex> lock(mutex);
    json found;
    changed.wait_for(lock, 3s, [&] {
      size_t seen = 0;
      for (const auto &message : sent)
        if (message["t"] == t && ++seen == n) {
          found = message;
          return true;
        }
      return false;
    });
    return found;
  }
  std::vector<json> Sent() {
    std::lock_guard<std::mutex> lock(mutex);
    return sent;
  }
  // Everything sent before this was handled: a cancel or reveal is answered by nothing, so a
  // message that always is (placing a batch that does not exist) goes after it.
  void Settle() {
    auto settled = [this] {
      size_t count = 0;
      for (const auto &message : sent)
        if (message["t"] == "placed" && message["batch"] == kSettle) count++;
      return count;
    };
    std::unique_lock<std::mutex> lock(mutex);
    size_t before = settled();
    lock.unlock();
    Send({{"t", "place"}, {"batch", kSettle}, {"x", 0}, {"y", 0}});
    lock.lock();
    changed.wait_for(lock, 3s, [&] { return settled() > before; });
  }
  static constexpr int kSettle = 987654;
  size_t CountOf(const std::string &t) {
    std::lock_guard<std::mutex> lock(mutex);
    size_t count = 0;
    for (const auto &message : sent)
      if (message["t"] == t) count++;
    return count;
  }
};

}  // namespace

TEST(FileReceiver, SavesAnOfferedFileOnceAllOfItArrived) {
  Channel channel;
  channel.Send({{"t", "offer"}, {"id", 1}, {"name", "report.pdf"}, {"size", 10}});
  EXPECT_EQ(channel.WaitFor("accept"), (json{{"id", 1}, {"t", "accept"}}));
  channel.SendBytes("hello");
  EXPECT_EQ(channel.WaitFor("ack"), (json{{"id", 1}, {"received", 5}, {"t", "ack"}}));
  // Not there under its name until it is whole.
  EXPECT_TRUE(channel.host.files.empty());
  channel.SendBytes("world");
  EXPECT_EQ(channel.WaitFor("ack", 2)["received"], 10);
  EXPECT_EQ(channel.WaitFor("done"), (json{{"id", 1}, {"name", "report.pdf"}, {"t", "done"}}));
  EXPECT_EQ(channel.host.files["report.pdf"], "helloworld");
  EXPECT_EQ(channel.host.PartialCount(), 0u);
}

TEST(FileReceiver, NeverReplacesAFileAndSavesAnEmptyOneAtOnce) {
  Channel channel;
  channel.host.files["notes.txt"] = "older";
  channel.host.files["notes 2.txt"] = "older";
  channel.Send({{"t", "offer"}, {"id", 1}, {"name", "notes.txt"}, {"size", 0}});
  EXPECT_EQ(channel.WaitFor("done")["name"], "notes 3.txt");
  EXPECT_EQ(channel.host.files["notes.txt"], "older");
  EXPECT_EQ(channel.host.files["notes 3.txt"], "");
}

TEST(FileReceiver, SavesUnderANameWindowsTakes) {
  Channel channel;
  channel.Send({{"t", "offer"}, {"id", 1}, {"name", "..\\a/b:c*?.txt"}, {"size", 0}});
  EXPECT_EQ(channel.WaitFor("done")["name"], ".._a_b_c__.txt");
  EXPECT_EQ(files::SafeFileName("CON"), "_CON");
  EXPECT_EQ(files::SafeFileName("nul.txt"), "_nul.txt");
  EXPECT_EQ(files::SafeFileName("console.txt"), "console.txt");
  EXPECT_EQ(files::SafeFileName("trailing. . "), "trailing");
  EXPECT_EQ(files::SafeFileName(".."), "file");
  EXPECT_EQ(files::SafeFileName("  "), "file");
  EXPECT_EQ(files::SafeFileName("tab\there\x7f"), "tab_here_");
  EXPECT_EQ(files::SafeFileName("a\"b<c>d|e"), "a_b_c_d_e");
  // At most 240 bytes, the extension kept, never cutting a character in two.
  std::string longName;
  for (int i = 0; i < 100; i++) longName += "\xe6\x96\x87";  // 文
  std::string safe = files::SafeFileName(longName + ".docx");
  EXPECT_LE(safe.size(), 240u);
  EXPECT_EQ(safe.substr(safe.size() - 5), ".docx");
  EXPECT_EQ((safe.size() - 5) % 3, 0u);
  EXPECT_EQ(files::Numbered("photo.jpeg", 1), "photo.jpeg");
  EXPECT_EQ(files::Numbered("photo.jpeg", 2), "photo 2.jpeg");
  EXPECT_EQ(files::Numbered("README", 3), "README 3");
  EXPECT_EQ(files::Numbered(".gitignore", 2), ".gitignore 2");
  EXPECT_EQ(files::Utf16Prefix("a\xf0\x9f\x98\x80" "b", 2), "a");
  EXPECT_EQ(files::Utf16Prefix("a\xf0\x9f\x98\x80" "b", 3), "a\xf0\x9f\x98\x80");
}

TEST(FileReceiver, RefusesWhatTheViewerMayNotSend) {
  Channel channel;
  channel.allowed = false;
  channel.Send({{"t", "offer"}, {"id", 1}, {"name", "a.txt"}, {"size", 3}});
  EXPECT_EQ(channel.WaitFor("error"), (json{{"code", "not_allowed"}, {"id", 1}, {"message", ""}, {"t", "error"}}));
  channel.allowed = true;
  // Over the relay, files are as large as the plan allows.
  channel.limit = 100;
  channel.Send({{"t", "offer"}, {"id", 2}, {"name", "big.iso"}, {"size", 101}});
  EXPECT_EQ(channel.WaitFor("error", 2), (json{{"code", "too_large_for_relay"}, {"id", 2}, {"message", "100"}, {"t", "error"}}));
  channel.host.deny = true;
  channel.Send({{"t", "offer"}, {"id", 3}, {"name", "a.txt"}, {"size", 3}});
  auto denied = channel.WaitFor("error", 3);
  EXPECT_EQ(denied["code"], "downloads_denied");
  EXPECT_EQ(denied["message"], "Access is denied.");
  EXPECT_TRUE(channel.host.files.empty());
}

TEST(FileReceiver, DropsAFileThatFailsOrIsCancelled) {
  Channel channel;
  channel.Send({{"t", "offer"}, {"id", 1}, {"name", "a.txt"}, {"size", 3}});
  channel.WaitFor("accept");
  channel.SendBytes("toolong");
  auto error = channel.WaitFor("error");
  EXPECT_EQ(error["code"], "write_failed");
  EXPECT_EQ(error["id"], 1);
  EXPECT_EQ(channel.host.PartialCount(), 0u);
  // Bytes on their way when it failed are dropped, not taken for the next file.
  channel.SendBytes("abc");

  channel.Send({{"t", "offer"}, {"id", 2}, {"name", "b.txt"}, {"size", 6}});
  channel.WaitFor("accept", 2);
  channel.SendBytes("abc");
  channel.WaitFor("ack");
  EXPECT_EQ(channel.host.PartialCount(), 1u);
  channel.Send({{"t", "cancel"}, {"id", 2}});
  channel.Settle();
  EXPECT_EQ(channel.host.PartialCount(), 0u);
  EXPECT_EQ(channel.CountOf("done"), 0u);

  channel.host.failWrites = true;
  channel.Send({{"t", "offer"}, {"id", 3}, {"name", "c.txt"}, {"size", 3}});
  channel.WaitFor("accept", 3);
  channel.SendBytes("abc");
  auto failed = channel.WaitFor("error", 2);
  EXPECT_EQ(failed["code"], "write_failed");
  EXPECT_EQ(failed["message"], "The disk is full.");
  EXPECT_TRUE(channel.host.files.empty());
}

TEST(FileReceiver, ANewOfferEndsTheFileBeforeIt) {
  Channel channel;
  channel.Send({{"t", "offer"}, {"id", 1}, {"name", "a.txt"}, {"size", 6}});
  channel.WaitFor("accept");
  channel.SendBytes("abc");
  channel.Send({{"t", "offer"}, {"id", 2}, {"name", "b.txt"}, {"size", 3}});
  channel.WaitFor("accept", 2);
  channel.SendBytes("xyz");
  EXPECT_EQ(channel.WaitFor("done")["id"], 2);
  EXPECT_EQ(channel.host.files.size(), 1u);
  EXPECT_EQ(channel.host.files["b.txt"], "xyz");
  EXPECT_EQ(channel.host.PartialCount(), 0u);
}

TEST(FileReceiver, DropsABatchWhereTheViewerLetGo) {
  Channel channel;
  channel.Send({{"t", "offer"}, {"batch", 7}, {"id", 1}, {"name", "a.txt"}, {"size", 1}});
  channel.SendBytes("a");
  channel.Send({{"t", "offer"}, {"batch", 7}, {"id", 2}, {"name", "b.txt"}, {"size", 1}});
  channel.SendBytes("b");
  channel.Send({{"t", "place"}, {"batch", 7}, {"x", 0.25}, {"y", 1}});
  EXPECT_EQ(channel.WaitFor("placed"), (json{{"app", "Notepad"}, {"batch", 7}, {"dropped", true}, {"t", "placed"}}));
  ASSERT_EQ(channel.host.placed.size(), 1u);
  EXPECT_EQ(channel.host.placed[0].paths,
            (std::vector<std::string>{"C:\\Users\\me\\Downloads\\a.txt", "C:\\Users\\me\\Downloads\\b.txt"}));
  EXPECT_EQ(channel.host.placed[0].x, 0.25);
  EXPECT_EQ(channel.host.placed[0].y, 1);

  // A batch is placed once; one with nothing saved, or for a streamed window, is not dropped.
  channel.Send({{"t", "place"}, {"batch", 7}, {"x", 0.5}, {"y", 0.5}});
  EXPECT_EQ(channel.WaitFor("placed", 2), (json{{"batch", 7}, {"dropped", false}, {"t", "placed"}}));
  channel.Send({{"t", "offer"}, {"batch", 8}, {"id", 3}, {"name", "c.txt"}, {"size", 1}});
  channel.SendBytes("c");
  channel.Send({{"t", "place"}, {"batch", 8}, {"windowId", 42}, {"x", 0.5}, {"y", 0.5}});
  EXPECT_EQ(channel.WaitFor("placed", 3), (json{{"batch", 8}, {"dropped", false}, {"t", "placed"}}));
  EXPECT_EQ(channel.host.placed.size(), 1u);

  // Nothing is dropped for a viewer that no longer sees the desktop; the files stay saved.
  channel.Send({{"t", "offer"}, {"batch", 9}, {"id", 4}, {"name", "d.txt"}, {"size", 1}});
  channel.SendBytes("d");
  channel.WaitFor("done", 4);
  channel.allowed = false;
  channel.Send({{"t", "place"}, {"batch", 9}, {"x", 0.5}, {"y", 0.5}});
  EXPECT_EQ(channel.WaitFor("placed", 4)["dropped"], false);
  EXPECT_EQ(channel.host.placed.size(), 1u);
  EXPECT_EQ(channel.host.files.count("d.txt"), 1u);
}

TEST(FileReceiver, NamesNoAppWhenItCannotTell) {
  Channel channel;
  channel.host.outcome = {false, std::nullopt};
  channel.Send({{"t", "offer"}, {"batch", 1}, {"id", 1}, {"name", "a.txt"}, {"size", 0}});
  channel.Send({{"t", "place"}, {"batch", 1}, {"x", 0}, {"y", 0}});
  EXPECT_EQ(channel.WaitFor("placed"), (json{{"batch", 1}, {"dropped", false}, {"t", "placed"}}));
}

TEST(FileReceiver, RevealsASavedFileOnlyWhileTheDesktopIsShown) {
  Channel channel;
  channel.Send({{"t", "offer"}, {"id", 5}, {"name", "a.txt"}, {"size", 0}});
  channel.WaitFor("done");
  channel.Send({{"t", "reveal"}, {"id", 5}});
  channel.Send({{"t", "reveal"}, {"id", 6}});
  channel.Settle();
  EXPECT_EQ(channel.host.revealed, (std::vector<std::string>{"C:\\Users\\me\\Downloads\\a.txt"}));
  channel.allowed = false;
  channel.Send({{"t", "reveal"}, {"id", 5}});
  channel.Settle();
  EXPECT_EQ(channel.host.revealed.size(), 1u);
}

TEST(FileReceiver, IgnoresMalformedMessages) {
  Channel channel;
  channel.SendText("not json");
  channel.Send({{"t", "offer"}, {"id", 1}, {"name", ""}, {"size", 1}});
  channel.Send({{"t", "offer"}, {"id", 1}, {"name", std::string(1025, 'a')}, {"size", 1}});
  channel.Send({{"t", "offer"}, {"id", -1}, {"name", "a"}, {"size", 1}});
  channel.Send({{"t", "offer"}, {"id", 1}, {"name", "a"}, {"size", 1.5}});
  channel.Send({{"t", "offer"}, {"batch", "x"}, {"id", 1}, {"name", "a"}, {"size", 1}});
  channel.Send({{"t", "place"}, {"batch", 1}, {"x", 1.5}, {"y", 0}});
  channel.Send({{"t", "place"}, {"batch", 1}, {"x", 0}, {"y", 0}, {"windowId", 0}});
  channel.Send({{"t", "launch"}, {"id", 1}});
  // Bytes with no offer before them.
  channel.SendBytes("stray");
  channel.Settle();
  auto sent = channel.Sent();
  ASSERT_EQ(sent.size(), 1u);
  EXPECT_EQ(sent[0]["batch"], Channel::kSettle);
  // 1024 UTF-16 units is the limit, whatever the bytes: an emoji is two.
  std::string emoji;
  for (int i = 0; i < 512; i++) emoji += "\xf0\x9f\x98\x80";
  channel.Send({{"t", "offer"}, {"id", 2}, {"name", emoji}, {"size", 0}});
  EXPECT_EQ(channel.WaitFor("done")["id"], 2);
  channel.Send({{"t", "offer"}, {"id", 3}, {"name", emoji + "a"}, {"size", 0}});
  channel.Settle();
  EXPECT_EQ(channel.CountOf("done"), 1u);
}

TEST(FileReceiver, RemovesThePartialFileAndFallsSilentOnClose) {
  Channel channel;
  channel.Send({{"t", "offer"}, {"id", 1}, {"name", "a.txt"}, {"size", 6}});
  channel.WaitFor("accept");
  channel.SendBytes("abc");
  channel.WaitFor("ack");
  channel.receiver.Close();
  EXPECT_EQ(channel.host.PartialCount(), 0u);
  size_t before = channel.Sent().size();
  channel.SendBytes("def");
  channel.Send({{"t", "offer"}, {"id", 2}, {"name", "b.txt"}, {"size", 0}});
  std::this_thread::sleep_for(50ms);
  EXPECT_EQ(channel.Sent().size(), before);
  EXPECT_TRUE(channel.host.files.empty());
}
