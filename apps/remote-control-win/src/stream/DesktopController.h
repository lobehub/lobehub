#pragma once

#include <atomic>
#include <chrono>
#include <cstdint>
#include <functional>
#include <memory>
#include <optional>
#include <string>

#include "stream/Clipboard.h"
#include "stream/CursorWatch.h"
#include "stream/Desktop.h"
#include "stream/FileReceiver.h"
#include "stream/PeerSession.h"
#include "stream/Policy.h"
#include "stream/RdpTunnel.h"
#include "stream/StreamProtocol.h"

namespace lobe::stream {

// What someone other than this PC's owner may do, on a grant the owner gave. Either way they get the
// picture of the desktop and nothing beside it: no sound, files or Remote Desktop, and nothing of
// this PC's clipboard.
enum class GuestAccess {
  View,
  // The pointer and the keyboard too, and text put on the clipboard to be pasted.
  Control,
};

struct ConsentAnswer {
  bool granted = false;
  // Handed to the viewer: the person at the PC allowed it from now on.
  std::optional<std::string> credential;
};

// One session's application logic, as host/publisherController.ts runs it for the desktop: answers
// the viewer's hello with what it can stream (the desktop only, on Windows), asks the person at the
// PC before showing it, opens capture at the size and bitrate the path and the viewer allow, and
// feeds receiver reports into rate control. Runs on the session queue; `post` gets it back there.
class DesktopController {
 public:
  struct Deps {
    DesktopPlatform *platform = nullptr;
    PeerSession *peer = nullptr;
    // Runs the function later on the session queue, if this session still exists then.
    std::function<void(std::function<void(DesktopController &)>)> post;
    // The same, after a delay.
    std::function<void(std::chrono::milliseconds, std::function<void(DesktopController &)>)> postAfter;
    std::function<void(const std::string &viewerName, const std::optional<std::string> &credential,
                       std::function<void(ConsentAnswer)> answer)>
        requestConsent;
    // Who watches, and whether the desktop is now streamed to them.
    std::function<void(const std::string &viewerName, bool streaming)> publishing;
    // The desktop's input, once it is streamed; nothing while it is not.
    std::function<std::function<void(const InputMessage &)>()> openInput;
    // The plan's relay limit, in Mbit/s, kept while the session goes through the relay.
    std::optional<double> relayBitrateMbps;
    // The plan's largest file over the relay, in bytes, while the session goes through it.
    std::optional<int64_t> relayFileBytes;
    // Set for a guest; nothing is one of the owner's own devices.
    std::optional<GuestAccess> guest;
  };

  explicit DesktopController(Deps deps);
  ~DesktopController();

  void OnControl(const ControlMessage &message);
  void OnInput(const InputMessage &message);
  void OnStats(const CongestionSignal &signal);
  void OnKeyframeRequest();
  void OnClipboard(const std::vector<uint8_t> &data, bool binary);
  void OnFiles(const std::vector<uint8_t> &data, bool binary);
  void OnRdp(const std::vector<uint8_t> &data, bool binary);
  void OnRdpClosed();
  // Stops capture and input; nothing is sent after it.
  void Close();

 private:
  void SendSources();
  void Select(const std::string &kind);
  void Authorize(uint64_t generation, std::function<void(DesktopController &, bool)> then);
  void OpenDesktop(uint64_t generation);
  void CloseActive();
  void SetQuality(const Quality &quality);
  BitrateLimits Limits();
  void ReportEncoder();
  void SendError(const char *code, const char *message);
  void SendDropTarget(double x, double y);
  void DropOverRdp(const control::RdpDrop &drop);
  void DragOutOfRdp(const control::RdpDragOut &drag);
  void ApplyAudio();
  void OfferRdp();
  bool RdpAllowed();
  void RdpSwitched(bool active);
  void ResumeAfterRdp(uint64_t generation, int tries);

  Deps deps_;
  std::optional<control::Hello> hello_;
  Quality quality_;
  std::optional<Link> link_;
  std::unique_ptr<Aimd> aimd_;
  std::unique_ptr<Capture> capture_;
  std::function<void(const InputMessage &)> input_;
  // One per session, so a shape's image goes to the viewer once however often capture reopens.
  std::unique_ptr<CursorWatch> cursor_;
  // Whether the desktop is shown to this viewer now; clipboard sync reads it from its own thread.
  std::shared_ptr<std::atomic<bool>> shown_ = std::make_shared<std::atomic<bool>>(false);
  std::unique_ptr<ClipboardServer> clipboard_;
  // Null where this PC takes no dropped files.
  std::unique_ptr<FileReceiver> files_;
  std::unique_ptr<AudioCapture> audio_;
  // The viewer's sound switch; on until it says otherwise, as a desktop streamed from a Mac.
  std::optional<bool> audioChoice_;
  // The person at the PC allowed the desktop in this session; reopening does not ask again.
  bool desktopAllowed_ = false;
  // Bumped by every selection, so a consent answer or a reopen for an older one is dropped.
  uint64_t generation_ = 0;
  bool closed_ = false;
  std::chrono::steady_clock::time_point lastEncoderReport_{};
  // Remote Desktop over rdp-v1, offered once the desktop is allowed where the PC and link permit it.
  RdpHost *rdpHost_ = nullptr;
  std::unique_ptr<RdpTunnel> rdp_;
  // The desktop goes over RDP now: no capture, and the viewer's control messages wait.
  bool rdpActive_ = false;
  // Expires with this controller; delayed work checks it.
  std::shared_ptr<int> life_ = std::make_shared<int>(0);
};

}  // namespace lobe::stream
