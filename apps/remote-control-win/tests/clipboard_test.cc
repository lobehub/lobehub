#include <gtest/gtest.h>

#include <atomic>
#include <chrono>
#include <mutex>
#include <nlohmann/json.hpp>
#include <string>
#include <thread>
#include <vector>

#include "stream/Clipboard.h"

using namespace std::chrono_literals;
using nlohmann::json;
using namespace lobe::stream;

namespace {

struct FakePasteboard : Pasteboard {
  std::mutex mutex;
  uint64_t count = 0;
  std::optional<ClipboardContent> content;
  std::vector<ClipboardContent> written;
  bool refuse = false;

  // Someone at the PC copies something.
  void Copy(ClipboardContent next) {
    std::lock_guard<std::mutex> lock(mutex);
    content = std::move(next);
    count++;
  }
  uint64_t ChangeCount() override {
    std::lock_guard<std::mutex> lock(mutex);
    return count;
  }
  std::optional<ClipboardContent> Read() override {
    std::lock_guard<std::mutex> lock(mutex);
    return content;
  }
  bool Write(const ClipboardContent &next, std::string &error) override {
    std::lock_guard<std::mutex> lock(mutex);
    if (refuse) {
      error = "The clipboard is busy.";
      return false;
    }
    written.push_back(next);
    content = next;
    count++;
    return true;
  }
};

ClipboardContent Text(const std::string &text) { return {"text/plain", std::vector<uint8_t>(text.begin(), text.end())}; }

struct Channel {
  FakePasteboard pasteboard;
  std::atomic<bool> allowed{true};
  std::mutex mutex;
  std::vector<clipboard::Wire> sent;
  ClipboardServer server{&pasteboard, [this] { return allowed.load(); },
                         [this](clipboard::Wire wire) {
                           std::lock_guard<std::mutex> lock(mutex);
                           sent.push_back(std::move(wire));
                         },
                         10ms};

  void Send(const json &message) {
    std::string text = message.dump();
    server.OnMessage(reinterpret_cast<const uint8_t *>(text.data()), text.size(), false);
  }
  void SendBytes(const std::string &bytes) {
    server.OnMessage(reinterpret_cast<const uint8_t *>(bytes.data()), bytes.size(), true);
  }
  std::vector<clipboard::Wire> Sent() {
    std::lock_guard<std::mutex> lock(mutex);
    return sent;
  }
  std::vector<json> Messages() {
    std::vector<json> out;
    for (auto &wire : Sent())
      if (!wire.binary) out.push_back(json::parse(std::string(wire.data.begin(), wire.data.end())));
    return out;
  }
  bool WaitForMessages(size_t count, std::chrono::milliseconds limit = 2s) {
    auto until = std::chrono::steady_clock::now() + limit;
    while (Messages().size() < count) {
      if (std::chrono::steady_clock::now() > until) return false;
      std::this_thread::sleep_for(5ms);
    }
    return true;
  }
};

}  // namespace

TEST(Clipboard, SplitsContentsIntoAHeaderAndChunks) {
  ClipboardContent big{"image/png", std::vector<uint8_t>(clipboard::kChunkBytes * 2 + 5, 7)};
  auto wires = clipboard::EncodeContent(4, big, 2);
  ASSERT_EQ(wires.size(), 4u);
  EXPECT_FALSE(wires[0].binary);
  auto header = json::parse(std::string(wires[0].data.begin(), wires[0].data.end()));
  EXPECT_EQ(header, (json{{"id", 4}, {"mime", "image/png"}, {"size", big.bytes.size()}, {"t", "data"}, {"visit", 2}}));
  EXPECT_EQ(wires[1].data.size(), clipboard::kChunkBytes);
  EXPECT_EQ(wires[3].data.size(), 5u);
  EXPECT_TRUE(wires[3].binary);
}

TEST(Clipboard, SendsThePcsClipboardWhenAsked) {
  Channel channel;
  channel.pasteboard.Copy(Text("copied on the PC"));
  channel.Send({{"t", "get"}, {"id", 1}});
  auto sent = channel.Sent();
  ASSERT_EQ(sent.size(), 2u);
  EXPECT_EQ(json::parse(std::string(sent[0].data.begin(), sent[0].data.end()))["size"], 16);
  EXPECT_EQ(std::string(sent[1].data.begin(), sent[1].data.end()), "copied on the PC");
}

TEST(Clipboard, AnswersEmptyOrAnErrorWhenThereIsNothingToSend) {
  Channel channel;
  channel.Send({{"t", "get"}, {"id", 1}});
  EXPECT_EQ(channel.Messages().back(), (json{{"id", 1}, {"t", "empty"}}));
  channel.allowed = false;
  channel.pasteboard.Copy(Text("secret"));
  channel.Send({{"t", "get"}, {"id", 2}});
  EXPECT_EQ(channel.Messages().back()["t"], "error");
  EXPECT_EQ(channel.Sent().size(), 2u);
}

TEST(Clipboard, PutsWhatTheViewerSendsOnThePcsClipboard) {
  Channel channel;
  std::string text(clipboard::kChunkBytes + 3, 'x');
  channel.Send({{"t", "data"}, {"id", 3}, {"mime", "text/plain"}, {"size", text.size()}});
  channel.SendBytes(text.substr(0, clipboard::kChunkBytes));
  EXPECT_TRUE(channel.pasteboard.written.empty());
  channel.SendBytes(text.substr(clipboard::kChunkBytes));
  ASSERT_EQ(channel.pasteboard.written.size(), 1u);
  EXPECT_EQ(channel.pasteboard.written[0], Text(text));
  EXPECT_EQ(channel.Messages().back(), (json{{"id", 3}, {"t", "ok"}}));

  channel.pasteboard.refuse = true;
  channel.Send({{"t", "data"}, {"id", 4}, {"mime", "text/plain"}, {"size", 1}});
  channel.SendBytes("y");
  EXPECT_EQ(channel.Messages().back(), (json{{"id", 4}, {"message", "The clipboard is busy."}, {"t", "error"}}));
}

TEST(Clipboard, DropsWhatDoesNotFollowTheProtocol) {
  Channel channel;
  channel.SendBytes("bytes without a header");
  channel.Send({{"t", "data"}, {"id", 1}, {"mime", "text/html"}, {"size", 1}});
  channel.Send({{"t", "data"}, {"id", 1}, {"mime", "text/plain"}, {"size", clipboard::kMaxBytes + 1}});
  channel.Send({{"t", "get"}, {"id", -1}});
  channel.Send({{"t", "get"}, {"id", 1.5}});
  std::string garbage = "{not json";
  channel.server.OnMessage(reinterpret_cast<const uint8_t *>(garbage.data()), garbage.size(), false);
  EXPECT_TRUE(channel.Sent().empty());

  // More bytes than announced: the transfer is dropped, and the next one works.
  channel.Send({{"t", "data"}, {"id", 2}, {"mime", "text/plain"}, {"size", 2}});
  channel.SendBytes("abc");
  channel.SendBytes("de");
  EXPECT_TRUE(channel.pasteboard.written.empty());
  channel.Send({{"t", "data"}, {"id", 3}, {"mime", "text/plain"}, {"size", 2}});
  channel.SendBytes("ok");
  ASSERT_EQ(channel.pasteboard.written.size(), 1u);
  EXPECT_EQ(channel.pasteboard.written[0], Text("ok"));
}

TEST(Clipboard, SyncSendsWhatIsCopiedOnThePcDuringTheVisitOnly) {
  Channel channel;
  channel.pasteboard.Copy(Text("before the visit"));
  channel.Send({{"t", "sync"}, {"id", 1}, {"active", true}, {"visit", 7}});
  EXPECT_EQ(channel.Messages().back(), (json{{"id", 1}, {"t", "ok"}}));
  std::this_thread::sleep_for(50ms);
  EXPECT_EQ(channel.Messages().size(), 1u);

  channel.pasteboard.Copy(Text("during"));
  ASSERT_TRUE(channel.WaitForMessages(2));
  auto header = channel.Messages()[1];
  EXPECT_EQ(header["t"], "data");
  EXPECT_EQ(header["visit"], 7);
  auto sent = channel.Sent();
  EXPECT_EQ(std::string(sent.back().data.begin(), sent.back().data.end()), "during");

  // What the viewer copied and sync wrote is not sent back.
  channel.Send({{"t", "data"}, {"id", 2}, {"mime", "text/plain"}, {"size", 4}, {"visit", 7}});
  channel.SendBytes("mine");
  std::this_thread::sleep_for(50ms);
  auto messages = channel.Messages();
  EXPECT_EQ(messages.back(), (json{{"id", 2}, {"t", "ok"}}));
  EXPECT_EQ(messages.size(), 3u);

  // Leaving: what was copied right before goes with the viewer, nothing after.
  channel.pasteboard.Copy(Text("as it left"));
  channel.Send({{"t", "sync"}, {"id", 3}, {"active", false}, {"visit", 7}});
  messages = channel.Messages();
  EXPECT_EQ(messages.back(), (json{{"id", 3}, {"t", "ok"}}));
  EXPECT_EQ(messages[messages.size() - 2]["t"], "data");
  size_t count = messages.size();
  channel.pasteboard.Copy(Text("after"));
  std::this_thread::sleep_for(50ms);
  EXPECT_EQ(channel.Messages().size(), count);
}

TEST(Clipboard, SyncTellsTheViewerAboutWhatIsTooLarge) {
  Channel channel;
  channel.Send({{"t", "sync"}, {"id", 1}, {"active", true}, {"visit", 2}});
  channel.pasteboard.Copy({"image/png", std::vector<uint8_t>(clipboard::kMaxBytes + 1)});
  ASSERT_TRUE(channel.WaitForMessages(2));
  EXPECT_EQ(channel.Messages()[1], (json{{"id", 1}, {"t", "too-large"}, {"visit", 2}}));
}

TEST(Clipboard, SyncSendsNothingWhileTheDesktopIsNotShown) {
  Channel channel;
  channel.Send({{"t", "sync"}, {"id", 1}, {"active", true}, {"visit", 1}});
  channel.allowed = false;
  channel.pasteboard.Copy(Text("while hidden"));
  std::this_thread::sleep_for(60ms);
  channel.allowed = true;
  std::this_thread::sleep_for(60ms);
  EXPECT_EQ(channel.Messages().size(), 1u);
  channel.Send({{"t", "data"}, {"id", 2}, {"mime", "text/plain"}, {"size", 1}, {"visit", 1}});
  channel.allowed = false;
  channel.SendBytes("z");
  EXPECT_TRUE(channel.pasteboard.written.empty());
  EXPECT_EQ(channel.Messages().back()["t"], "error");
}

TEST(Clipboard, SendsNothingOnceClosed) {
  Channel channel;
  channel.Send({{"t", "sync"}, {"id", 1}, {"active", true}, {"visit", 1}});
  channel.server.Close();
  channel.pasteboard.Copy(Text("after close"));
  std::this_thread::sleep_for(50ms);
  channel.Send({{"t", "get"}, {"id", 2}});
  EXPECT_EQ(channel.Messages().size(), 1u);
}
