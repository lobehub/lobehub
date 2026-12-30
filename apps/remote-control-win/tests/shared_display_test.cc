#include <gtest/gtest.h>

#include <atomic>
#include <chrono>
#include <future>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

#include "stream/SharedDisplay.h"

using namespace lobe::stream;

namespace {

// A display that counts captures; the test pushes frames and stops through them.
struct CountingDisplay : DesktopPlatform {
  struct Fake : Capture {
    CountingDisplay *owner;
    CaptureOptions options;
    std::function<void(EncodedFrame &&)> frames;
    std::function<void(std::string)> stopped;
    int keyframes = 0;
    uint32_t bitrate = 0;
    bool closed = false;
    void RequestKeyframe() override { keyframes++; }
    void SetBitrate(uint32_t value) override { bitrate = value; }
    void Close() override {
      closed = true;
      owner->open--;
    }
  };
  int opened = 0;
  int open = 0;
  // Each must be gone before the next opens: Windows duplicates an output once.
  int mostOpenAtOnce = 0;
  bool fail = false;
  Fake *last = nullptr;

  DisplayInfo MainDisplay() override { return {1920, 1080, 1920, 1080}; }
  std::unique_ptr<Capture> OpenDisplay(const CaptureOptions &options, std::function<void(EncodedFrame &&)> frames,
                                       std::function<void(std::string)> stopped, std::string &error) override {
    if (fail) {
      error = "DuplicateOutput failed";
      return nullptr;
    }
    auto fake = std::make_unique<Fake>();
    fake->owner = this;
    fake->options = options;
    fake->frames = std::move(frames);
    fake->stopped = std::move(stopped);
    fake->bitrate = options.bitrate;
    opened++;
    open++;
    mostOpenAtOnce = std::max(mostOpenAtOnce, open);
    last = fake.get();
    return fake;
  }
  void Frame(int width = 1280, int height = 720) {
    EncodedFrame frame;
    frame.width = width;
    frame.height = height;
    last->frames(std::move(frame));
  }
};

struct Watcher {
  int frames = 0;
  std::vector<std::string> stops;
  std::unique_ptr<Capture> capture;
  void Open(SharedDisplay &display, CaptureOptions options) {
    std::string error;
    capture = display.OpenDisplay(
        options, [this](EncodedFrame &&) { frames++; }, [this](std::string message) { stops.push_back(message); }, error);
  }
};

const CaptureOptions k720{1280, 720, 60, 8'000'000};

// A display whose encoder hands out frames while holding its own lock, and takes that lock for a
// keyframe or a bitrate, as DisplayStream does with encodeMutex_.
struct LockingDisplay : DesktopPlatform {
  struct Fake : Capture {
    LockingDisplay *owner = nullptr;
    std::function<void(EncodedFrame &&)> frames;
    void RequestKeyframe() override { owner->Asked(); }
    void SetBitrate(uint32_t) override { owner->Asked(); }
    void Close() override {}
  };
  std::mutex encode;
  std::atomic<bool> asking{false};
  Fake *last = nullptr;

  void Asked() {
    asking = true;
    std::lock_guard<std::mutex> lock(encode);
  }
  DisplayInfo MainDisplay() override { return {1920, 1080, 1920, 1080}; }
  std::unique_ptr<Capture> OpenDisplay(const CaptureOptions &, std::function<void(EncodedFrame &&)> frames,
                                       std::function<void(std::string)>, std::string &) override {
    auto fake = std::make_unique<Fake>();
    fake->owner = this;
    fake->frames = std::move(frames);
    last = fake.get();
    return fake;
  }
  // A frame comes out of the encoder once a viewer is waiting for the encoder's lock.
  void FrameWhileAsked() {
    std::lock_guard<std::mutex> lock(encode);
    while (!asking) std::this_thread::yield();
    EncodedFrame frame;
    frame.width = 1280;
    frame.height = 720;
    last->frames(std::move(frame));
  }
};

// A viewer's request reaches the encoder while a frame is on its way out of it. Both finish: the
// shared capture's lock is not held across the call into the encoder.
void ExpectBothFinish(std::function<void(Capture &)> ask) {
  auto display = std::make_shared<LockingDisplay>();
  auto shared = std::make_shared<SharedDisplay>(*display);
  auto frames = std::make_shared<std::atomic<int>>(0);
  std::string error;
  std::shared_ptr<Capture> capture(
      shared->OpenDisplay(k720, [frames](EncodedFrame &&) { (*frames)++; }, [](std::string) {}, error));
  ASSERT_TRUE(capture);
  display->asking = false;
  auto done = std::make_shared<std::promise<void>>();
  auto finished = done->get_future();
  // Everything the two threads use is shared with them, so threads stuck for good keep it alive.
  std::thread([display, shared, capture, ask, done] {
    std::thread asker([capture, ask] { ask(*capture); });
    display->FrameWhileAsked();
    asker.join();
    done->set_value();
  }).detach();
  ASSERT_EQ(finished.wait_for(std::chrono::seconds(5)), std::future_status::ready)
      << "the frame and the request wait on each other";
  EXPECT_EQ(frames->load(), 1);
}

}  // namespace

TEST(SharedDisplay, ASecondViewerJoinsTheRunningCaptureFromAKeyframe) {
  CountingDisplay display;
  SharedDisplay shared(display);
  Watcher a, b;
  a.Open(shared, k720);
  b.Open(shared, {1280, 720, 60, 3'000'000});
  ASSERT_TRUE(a.capture && b.capture);
  EXPECT_EQ(display.opened, 1);
  EXPECT_EQ(display.last->keyframes, 1);
  // The encoder runs at what the slower viewer can take.
  EXPECT_EQ(display.last->bitrate, 3'000'000u);
  display.Frame();
  EXPECT_EQ(a.frames, 1);
  EXPECT_EQ(b.frames, 1);

  a.capture->SetBitrate(2'000'000);
  EXPECT_EQ(display.last->bitrate, 2'000'000u);
  a.capture->Close();
  EXPECT_EQ(display.last->bitrate, 3'000'000u);
  display.Frame();
  EXPECT_EQ(a.frames, 1);
  EXPECT_EQ(b.frames, 2);
  EXPECT_FALSE(display.last->closed);
  b.capture->Close();
  EXPECT_EQ(display.open, 0);
}

TEST(SharedDisplay, AViewerAtAnotherSizeMovesEveryoneToANewCapture) {
  CountingDisplay display;
  SharedDisplay shared(display);
  Watcher a, b;
  a.Open(shared, k720);
  b.Open(shared, {1920, 1080, 60, 8'000'000});
  EXPECT_EQ(display.opened, 2);
  EXPECT_EQ(display.mostOpenAtOnce, 1);
  EXPECT_EQ(display.last->options.width, 1920);
  display.Frame(1920, 1080);
  EXPECT_EQ(a.frames, 1);
  EXPECT_EQ(b.frames, 1);
  EXPECT_TRUE(a.stops.empty());
}

TEST(SharedDisplay, EveryViewerHearsWhenCaptureStops) {
  CountingDisplay display;
  SharedDisplay shared(display);
  Watcher a, b;
  a.Open(shared, k720);
  b.Open(shared, k720);
  display.last->stopped("display changed");
  EXPECT_EQ(a.stops, std::vector<std::string>{"display changed"});
  EXPECT_EQ(b.stops, std::vector<std::string>{"display changed"});
  // Closed from the sessions, not from the capture's own thread.
  EXPECT_EQ(display.open, 1);
  a.capture->Close();
  b.capture->Close();
  EXPECT_EQ(display.open, 0);

  // The next viewer gets a fresh capture.
  Watcher c;
  c.Open(shared, k720);
  EXPECT_EQ(display.opened, 2);
}

TEST(SharedDisplay, AFailedOpenTellsTheOthers) {
  CountingDisplay display;
  SharedDisplay shared(display);
  Watcher a, b;
  a.Open(shared, k720);
  display.fail = true;
  b.Open(shared, {1920, 1080, 60, 8'000'000});
  EXPECT_FALSE(b.capture);
  EXPECT_EQ(a.stops, std::vector<std::string>{"DuplicateOutput failed"});
  EXPECT_EQ(display.open, 0);
}

TEST(SharedDisplay, AKeyframeRequestDuringAFrameDoesNotDeadlock) {
  ExpectBothFinish([](Capture &capture) { capture.RequestKeyframe(); });
}

TEST(SharedDisplay, ABitrateChangeDuringAFrameDoesNotDeadlock) {
  ExpectBothFinish([](Capture &capture) { capture.SetBitrate(2'000'000); });
}
