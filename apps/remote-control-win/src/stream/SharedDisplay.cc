#include "stream/SharedDisplay.h"

#include <algorithm>

namespace lobe::stream {

namespace {

const char *kCaptureFailed = "The screen of the streamed PC could not be captured.";

}  // namespace

// The running capture and its viewers. Frames are handed out under `mutex`, so a viewer that
// closes gets none after Close returns, as Capture promises. Nothing calls into the capture while
// holding it: the capture hands out frames from inside a lock of its own (its encoder's), which
// closing, a keyframe and a bitrate take too, so a frame waiting for `mutex` and a call holding it
// would wait on each other for good.
struct SharedDisplay::Shared {
  DesktopPlatform &platform;
  std::mutex mutex;
  // Keeps calls into the capture in the order they were asked; never held by a frame.
  std::mutex calls;
  std::shared_ptr<Capture> capture;
  CaptureOptions options;
  std::vector<std::shared_ptr<Viewer>> viewers;
  // Bumped each time the capture is replaced or let go, so a late `stopped` from an old one is dropped.
  uint64_t generation = 0;
  // The capture stopped on its own; it waits to be closed from outside its threads.
  bool dead = false;

  explicit Shared(DesktopPlatform &platform) : platform(platform) {}

  uint32_t LowestBitrate() const {
    uint32_t lowest = 0;
    for (const auto &viewer : viewers)
      if (viewer->bitrate && (!lowest || viewer->bitrate < lowest)) lowest = viewer->bitrate;
    return lowest;
  }

  void Remove(const std::shared_ptr<Viewer> &viewer) { viewers.erase(std::remove(viewers.begin(), viewers.end(), viewer), viewers.end()); }

  // Brings the running capture in line with its viewers: the lowest bitrate any of them asked for,
  // and a keyframe. Called without `mutex`.
  void Apply(bool bitrate, bool keyframe) {
    std::lock_guard<std::mutex> ordered(calls);
    std::shared_ptr<Capture> running;
    uint32_t lowest = 0;
    {
      std::lock_guard<std::mutex> lock(mutex);
      if (!capture || dead) return;
      running = capture;
      lowest = LowestBitrate();
    }
    if (bitrate) running->SetBitrate(lowest);
    if (keyframe) running->RequestKeyframe();
  }
};

class SharedDisplay::Subscription : public Capture {
 public:
  Subscription(std::shared_ptr<Shared> shared, std::shared_ptr<Viewer> viewer) : shared_(std::move(shared)), viewer_(std::move(viewer)) {}
  ~Subscription() override { Close(); }

  void RequestKeyframe() override {
    {
      std::lock_guard<std::mutex> lock(shared_->mutex);
      if (closed_) return;
    }
    shared_->Apply(false, true);
  }

  void SetBitrate(uint32_t bitrate) override {
    {
      std::lock_guard<std::mutex> lock(shared_->mutex);
      if (closed_) return;
      viewer_->bitrate = bitrate;
    }
    shared_->Apply(true, false);
  }

  void Close() override {
    std::shared_ptr<Capture> last;
    bool others = false;
    {
      std::lock_guard<std::mutex> lock(shared_->mutex);
      if (closed_) return;
      closed_ = true;
      shared_->Remove(viewer_);
      if (shared_->viewers.empty()) {
        last = std::move(shared_->capture);
        shared_->generation++;
        shared_->dead = false;
      } else {
        others = true;
      }
    }
    if (last) last->Close();
    // The others may take more now.
    if (others) shared_->Apply(true, false);
  }

 private:
  std::shared_ptr<Shared> shared_;
  std::shared_ptr<Viewer> viewer_;
  bool closed_ = false;
};

SharedDisplay::SharedDisplay(DesktopPlatform &platform) : shared_(std::make_shared<Shared>(platform)) {}

SharedDisplay::~SharedDisplay() {
  std::shared_ptr<Capture> capture;
  {
    std::lock_guard<std::mutex> lock(shared_->mutex);
    capture = std::move(shared_->capture);
    shared_->viewers.clear();
    shared_->generation++;
  }
  if (capture) capture->Close();
}

DisplayInfo SharedDisplay::MainDisplay() { return shared_->platform.MainDisplay(); }

std::optional<CursorShape> SharedDisplay::CurrentCursor() { return shared_->platform.CurrentCursor(); }

std::unique_ptr<AudioCapture> SharedDisplay::OpenAudio(AudioPackets packets, std::string &error) {
  return shared_->platform.OpenAudio(std::move(packets), error);
}

Pasteboard *SharedDisplay::Clipboard() { return shared_->platform.Clipboard(); }

FileHost *SharedDisplay::Files() { return shared_->platform.Files(); }

RdpHost *SharedDisplay::Rdp() { return shared_->platform.Rdp(); }

std::unique_ptr<Capture> SharedDisplay::OpenDisplay(const CaptureOptions &options, std::function<void(EncodedFrame &&)> frames,
                                                    std::function<void(std::string)> stopped, std::string &error) {
  auto viewer = std::make_shared<Viewer>(Viewer{std::move(frames), std::move(stopped), options.bitrate});
  CaptureOptions next = options;
  std::shared_ptr<Capture> replaced;
  uint64_t opened = 0;
  bool joined = false;
  {
    std::lock_guard<std::mutex> lock(shared_->mutex);
    shared_->viewers.push_back(viewer);
    joined = shared_->capture && !shared_->dead && shared_->options.width == options.width &&
             shared_->options.height == options.height && shared_->options.frameRate == options.frameRate;
    if (!joined) {
      // A first viewer, or one at another size: everyone moves to a capture opened for it.
      next.bitrate = shared_->LowestBitrate();
      replaced = std::move(shared_->capture);
      shared_->dead = false;
      opened = ++shared_->generation;
    }
  }
  if (joined) {
    // The new viewer's decoder starts at a keyframe.
    shared_->Apply(true, true);
    return std::make_unique<Subscription>(shared_, viewer);
  }
  // The old capture goes first: Windows duplicates an output once per process.
  if (replaced) replaced->Close();

  std::weak_ptr<Shared> weak = shared_;
  auto fanOut = [weak](EncodedFrame &&frame) {
    auto shared = weak.lock();
    if (!shared) return;
    std::lock_guard<std::mutex> lock(shared->mutex);
    auto &viewers = shared->viewers;
    for (size_t i = 0; i < viewers.size(); i++) {
      if (i + 1 == viewers.size()) viewers[i]->frames(std::move(frame));
      else viewers[i]->frames(EncodedFrame(frame));
    }
  };
  auto ended = [weak, opened](std::string message) {
    auto shared = weak.lock();
    if (!shared) return;
    std::vector<std::shared_ptr<Viewer>> told;
    {
      std::lock_guard<std::mutex> lock(shared->mutex);
      if (opened != shared->generation) return;
      shared->dead = true;
      told = std::move(shared->viewers);
      shared->viewers.clear();
    }
    for (const auto &each : told) each->stopped(message);
  };
  auto capture = shared_->platform.OpenDisplay(next, fanOut, ended, error);

  std::vector<std::shared_ptr<Viewer>> told;
  {
    std::lock_guard<std::mutex> lock(shared_->mutex);
    if (capture) {
      shared_->capture = std::move(capture);
      shared_->options = next;
      return std::make_unique<Subscription>(shared_, viewer);
    }
    // Nobody gets a picture now: the others are told, as when capture stops on its own.
    shared_->Remove(viewer);
    told = std::move(shared_->viewers);
    shared_->viewers.clear();
  }
  for (const auto &each : told) each->stopped(error.empty() ? kCaptureFailed : error);
  return nullptr;
}

}  // namespace lobe::stream
