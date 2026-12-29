#include <gtest/gtest.h>

#include <atomic>
#include <mutex>
#include <thread>
#include <vector>

#include "stream/CursorWatch.h"

using namespace std::chrono_literals;
using nlohmann::json;
using lobe::stream::CursorShape;
using lobe::stream::CursorWatch;

// Mirrors host/__tests__/cursorWatch.test.ts.
namespace {

const CursorShape kArrow{"arrow", "QVJST1c=", 23, 22, 12, 11};
const CursorShape kHand{"hand", "SEFORA==", 32, 32, 12, 8};

struct Reader {
  std::mutex mutex;
  std::optional<CursorShape> shape = kArrow;
  std::atomic<int> reads{0};
  std::optional<CursorShape> Read() {
    reads++;
    std::lock_guard<std::mutex> lock(mutex);
    return shape;
  }
  void Set(std::optional<CursorShape> next) {
    std::lock_guard<std::mutex> lock(mutex);
    shape = next;
  }
};

struct Sent {
  std::mutex mutex;
  std::vector<json> messages;
  void Add(const json &message) {
    std::lock_guard<std::mutex> lock(mutex);
    messages.push_back(message);
  }
  std::vector<json> All() {
    std::lock_guard<std::mutex> lock(mutex);
    return messages;
  }
};

}  // namespace

TEST(CursorWatch, SendsTheImageTheFirstTimeAndOnlyTheIdAfterwards) {
  Reader reader;
  Sent sent;
  CursorWatch watch([&] { return reader.Read(); }, [&](const json &m) { sent.Add(m); }, 10ms);
  watch.Watch(1512);
  auto first = sent.All();
  ASSERT_EQ(first.size(), 1u);
  EXPECT_EQ(first[0], json::parse(R"({"type":"cursor","id":"arrow","png":"QVJST1c=","width":23,"height":22,"hotX":12,"hotY":11,"sourceWidth":1512})"));
  std::this_thread::sleep_for(80ms);
  EXPECT_EQ(sent.All().size(), 1u);
  reader.Set(kHand);
  std::this_thread::sleep_for(60ms);
  ASSERT_EQ(sent.All().size(), 2u);
  EXPECT_EQ(sent.All()[1]["id"], "hand");
  EXPECT_TRUE(sent.All()[1].contains("png"));
  reader.Set(kArrow);
  std::this_thread::sleep_for(60ms);
  ASSERT_EQ(sent.All().size(), 3u);
  EXPECT_EQ(sent.All()[2]["id"], "arrow");
  EXPECT_FALSE(sent.All()[2].contains("png"));
  watch.Stop();
}

TEST(CursorWatch, RepeatsTheShapeForANewCaptureWithoutItsImage) {
  Reader reader;
  Sent sent;
  CursorWatch watch([&] { return reader.Read(); }, [&](const json &m) { sent.Add(m); }, 10ms);
  watch.Watch(1512);
  watch.Watch(800);
  auto all = sent.All();
  ASSERT_EQ(all.size(), 2u);
  EXPECT_EQ(all[1]["sourceWidth"], 800);
  EXPECT_FALSE(all[1].contains("png"));
  watch.Stop();
}

TEST(CursorWatch, SendsNothingWhileHiddenAndStopsReadingOnceStopped) {
  Reader reader;
  reader.Set(std::nullopt);
  Sent sent;
  CursorWatch watch([&] { return reader.Read(); }, [&](const json &m) { sent.Add(m); }, 10ms);
  watch.Watch(1512);
  std::this_thread::sleep_for(60ms);
  EXPECT_TRUE(sent.All().empty());
  watch.Stop();
  int reads = reader.reads;
  std::this_thread::sleep_for(60ms);
  EXPECT_EQ(reader.reads.load(), reads);
}
