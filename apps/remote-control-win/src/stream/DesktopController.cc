#include "stream/DesktopController.h"

#include <memory>

#include "stream/DropProbe.h"

namespace lobe::stream {

using nlohmann::json;

namespace {

double NowMs() {
  return std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now().time_since_epoch()).count();
}

}  // namespace

DesktopController::DesktopController(Deps deps) : deps_(std::move(deps)) {
  DesktopPlatform *platform = deps_.platform;
  PeerSession *peer = deps_.peer;
  cursor_ = std::make_unique<CursorWatch>([platform] { return platform->CurrentCursor(); },
                                          [peer](const json &message) { peer->SendControl(message); });
  auto shown = shown_;
  clipboard_ = std::make_unique<ClipboardServer>(
      platform->Clipboard(), [shown] { return shown->load(); }, [peer](clipboard::Wire wire) { peer->SendClipboard(wire); });
  if (FileHost *host = platform->Files()) {
    auto relayFileBytes = deps_.relayFileBytes;
    files_ = std::make_unique<FileReceiver>(FileReceiver::Deps{
        host, [shown] { return shown->load(); },
        [peer, relayFileBytes]() -> std::optional<int64_t> { return peer->CurrentLink() == Link::Relay ? relayFileBytes : std::nullopt; },
        [peer](const std::string &text) { peer->SendFiles(text); }});
  }
}

DesktopController::~DesktopController() { Close(); }

void DesktopController::Close() {
  if (closed_) return;
  closed_ = true;
  generation_++;
  // Before the peer goes: the viewer is told, and the service may hand the session back.
  if (rdp_) {
    rdp_->Close();
    rdp_.reset();
  }
  rdpUdp_.reset();
  CloseActive();
  clipboard_->Close();
  // The partial file of a transfer cut short is gone with it.
  if (files_) files_->Close();
}

void DesktopController::OnControl(const ControlMessage &message) {
  if (closed_) return;
  // The one control for RDP itself: files the viewer put in its LobeHub drive, dropped where it let go.
  if (auto *drop = std::get_if<control::RdpDrop>(&message)) {
    DropOverRdp(*drop);
    return;
  }
  // And files dragged out of it: the viewer's pointer left the picture with the button held.
  if (auto *drag = std::get_if<control::RdpDragOut>(&message)) {
    DragOutOfRdp(*drag);
    return;
  }
  // The frame rate of the Remote Desktop session the viewer is about to sign in to.
  if (auto *rate = std::get_if<control::RdpFrameRate>(&message)) {
    bool set = rdpHost_ && RdpAllowed() && rdpHost_->SetFrameRate(rate->fps);
    deps_.peer->SendControl({{"type", "rdp-frame-rate"}, {"fps", rate->fps}, {"set", set}});
    return;
  }
  // Files dragged over the picture, whichever carries it: the stream or Remote Desktop.
  if (auto *hover = std::get_if<control::DropHover>(&message)) {
    SendDropTarget(hover->x, hover->y);
    return;
  }
  // While RDP shows the desktop, the stream's own controls would fight it (a select reopening capture).
  if (rdpActive_) return;
  if (auto *hello = std::get_if<control::Hello>(&message)) {
    hello_ = *hello;
    if (deps_.publishing) deps_.publishing(hello->viewerName, capture_ != nullptr);
    SendSources();
  } else if (auto *select = std::get_if<control::Select>(&message)) {
    Select(select->kind);
  } else if (auto *quality = std::get_if<control::QualityLimits>(&message)) {
    SetQuality(quality->quality);
  } else if (std::holds_alternative<control::ListWindows>(message)) {
    // Single windows are not streamed from Windows.
    deps_.peer->SendControl({{"type", "windows"}, {"windows", json::array()}});
  } else if (auto *audio = std::get_if<control::Audio>(&message)) {
    audioChoice_ = audio->enabled;
    ApplyAudio();
  } else if (std::holds_alternative<control::Unlock>(message)) {
    deps_.peer->SendControl({{"type", "unlock-result"}, {"outcome", "not_allowed"}});
  }
}

void DesktopController::OnInput(const InputMessage &message) {
  if (!closed_ && input_) input_(message);
}

void DesktopController::OnClipboard(const std::vector<uint8_t> &data, bool binary) {
  if (!closed_) clipboard_->OnMessage(data.data(), data.size(), binary);
}

void DesktopController::OnFiles(const std::vector<uint8_t> &data, bool binary) {
  if (!closed_ && files_) files_->OnMessage(data.data(), data.size(), binary);
}

void DesktopController::OnRdp(const std::vector<uint8_t> &data, bool binary) {
  if (!closed_ && rdp_) rdp_->OnMessage(data.data(), data.size(), binary);
}

void DesktopController::OnRdpClosed() {
  if (rdp_) rdp_->OnChannelClosed();
}

void DesktopController::OnRdpUdp(const std::vector<uint8_t> &datagram) {
  if (!closed_ && rdpUdp_) rdpUdp_->FromViewer(datagram.data(), datagram.size());
}

// Where files let go at a point would land: the window on top there, or the desktop. Nothing is
// droppable for a viewer not shown the desktop; a PC that takes no files never answers. Over Remote
// Desktop the session the tunnel signed in to answers, off this queue, as its own user sees it (a
// drop there goes through its LobeHub drive, whether or not the stream takes files); nothing when it
// cannot tell.
void DesktopController::SendDropTarget(double x, double y) {
  if (rdpActive_) {
    if (!rdpHost_) return;
    auto post = deps_.post;
    rdpHost_->DropTargetAt(x, y, [post](std::optional<DropTarget> target) {
      if (!target) return;
      post([target = *target](DesktopController &self) {
        if (!self.closed_ && self.rdpActive_) self.deps_.peer->SendControl(DropTargetMessage(target));
      });
    });
    return;
  }
  FileHost *host = deps_.platform->Files();
  if (!host) return;
  deps_.peer->SendControl(DropTargetMessage(shown_->load() ? host->TargetAt(x, y) : DropTarget{}));
}

// Only while this viewer's tunnel carries Remote Desktop: the drop lands in that session, never in
// one another viewer or the person at the PC has. The answer comes when the drop is done, off this
// queue (it takes a second or more).
void DesktopController::DropOverRdp(const control::RdpDrop &drop) {
  int64_t id = drop.id;
  if (!rdpActive_ || !rdpHost_) {
    deps_.peer->SendControl({{"type", "rdp-dropped"}, {"id", id}, {"dropped", false}, {"error", "Remote Desktop is not connected."}});
    return;
  }
  auto post = deps_.post;
  rdpHost_->Drop(drop.x, drop.y, drop.names, [post, id](RdpDropOutcome outcome) {
    post([id, outcome](DesktopController &self) {
      if (self.closed_) return;
      json message = {{"type", "rdp-dropped"}, {"id", id}, {"dropped", outcome.dropped}};
      if (!outcome.error.empty()) message["error"] = files::Utf16Prefix(outcome.error, 512);
      self.deps_.peer->SendControl(message);
    });
  });
}

// Answers rdp-drag-files (what the drag carries, empty when no file drag came), then rdp-drag-copied
// once Windows put them in the viewer's folder.
void DesktopController::DragOutOfRdp(const control::RdpDragOut &drag) {
  int64_t id = drag.id;
  if (!rdpActive_ || !rdpHost_) {
    deps_.peer->SendControl({{"type", "rdp-drag-files"}, {"id", id}, {"files", json::array()}});
    return;
  }
  auto post = deps_.post;
  rdpHost_->DragOut(
      drag.x, drag.y, static_cast<uint32_t>(id),
      [post, id](std::vector<RdpHost::DragFile> files) {
        post([id, files = std::move(files)](DesktopController &self) {
          if (self.closed_) return;
          json list = json::array();
          for (const auto &file : files) list.push_back({{"name", file.name}, {"size", file.size}, {"folder", file.folder}});
          self.deps_.peer->SendControl({{"type", "rdp-drag-files"}, {"id", id}, {"files", list}});
        });
      },
      [post, id](bool copied, std::string error) {
        post([id, copied, error = std::move(error)](DesktopController &self) {
          if (self.closed_) return;
          json message = {{"type", "rdp-drag-copied"}, {"id", id}, {"copied", copied}};
          if (!error.empty()) message["error"] = files::Utf16Prefix(error, 512);
          self.deps_.peer->SendControl(message);
        });
      });
}

void DesktopController::OnStats(const CongestionSignal &signal) {
  if (closed_ || !capture_ || !aimd_) return;
  capture_->SetBitrate(aimd_->Update(signal, NowMs()));
  ReportEncoder();
}

void DesktopController::OnKeyframeRequest() {
  if (!closed_ && capture_) capture_->RequestKeyframe();
}

void DesktopController::SendSources() {
  json message = {{"type", "sources"},
                  {"display", {{"available", true}}},
                  // Dropped files are saved to Downloads and dropped where the viewer let go.
                  {"files", deps_.platform->Files() != nullptr},
                  {"platform", "win32"},
                  {"quality", true},
                  // Windows has no Retina-style density to pick: the viewer offers none.
                  {"scale", false},
                  {"simulators", json::array()},
                  // No single windows from Windows: the viewer lists none to stream.
                  {"windows", false}};
  // Once Remote Desktop is offered: the account the viewer's sign-in sheet starts with.
  if (rdp_ && rdpHost_) {
    std::string account = rdpHost_->Account();
    if (!account.empty()) message["rdpAccount"] = account;
    // Its sign-in sheet offers 60 fps: Windows composes a Remote Desktop session at 30 otherwise.
    if (rdpHost_->SetsFrameRate()) message["rdpFrameRate"] = true;
  }
  deps_.peer->SendControl(message);
}

void DesktopController::Select(const std::string &kind) {
  uint64_t generation = ++generation_;
  if (kind != "display") {
    SendError("source_unavailable", "Only the desktop can be streamed from this PC.");
    return;
  }
  Authorize(generation, [generation](DesktopController &self, bool allowed) {
    if (self.closed_ || generation != self.generation_) return;
    if (!allowed) {
      self.SendError("consent_denied", "The person at the streamed PC did not allow this.");
      return;
    }
    self.OpenDesktop(generation);
  });
}

// The desktop needs the person at the PC to allow it, once per session; the viewer sees it pending
// and the answer, and keeps any credential issued.
void DesktopController::Authorize(uint64_t generation, std::function<void(DesktopController &, bool)> then) {
  if (desktopAllowed_) {
    then(*this, true);
    return;
  }
  deps_.peer->SendControl({{"type", "consent"}, {"state", "pending"}});
  std::string viewerName = hello_ ? hello_->viewerName : "";
  std::optional<std::string> credential = hello_ ? hello_->unattendedCredential : std::nullopt;
  auto post = deps_.post;
  auto answered = std::make_shared<bool>(false);
  auto onAnswer = [post, then, answered, generation](ConsentAnswer answer) {
    if (*answered) return;
    *answered = true;
    post([then, answer, generation](DesktopController &self) {
      if (self.closed_) return;
      self.deps_.peer->SendControl({{"type", "consent"}, {"state", answer.granted ? "granted" : "denied"}});
      if (answer.credential) self.deps_.peer->SendControl({{"type", "unattended-credential"}, {"credential", *answer.credential}});
      self.desktopAllowed_ = answer.granted;
      if (answer.granted) self.OfferRdp();
      then(self, answer.granted && generation == self.generation_);
    });
  };
  if (!deps_.requestConsent) {
    onAnswer(ConsentAnswer{});
    return;
  }
  deps_.requestConsent(viewerName, credential, onAnswer);
}

BitrateLimits DesktopController::Limits() {
  auto limits = LimitBitrate(DisplayBitrate(link_), RelayedCeiling(link_, quality_.maxBitrate, deps_.relayBitrateMbps));
  deps_.peer->SetPacing(PacingFor(link_, limits.max));
  return limits;
}

void DesktopController::OpenDesktop(uint64_t generation) {
  CloseActive();
  link_ = deps_.peer->CurrentLink();
  aimd_ = std::make_unique<Aimd>(Limits());
  DisplayInfo display = AtDensity(deps_.platform->MainDisplay(), quality_.scale);
  auto viewport = CaptureViewport(link_, hello_ ? hello_->viewport : std::nullopt, quality_.scale);
  Size size = FitDisplaySize(display.pixelWidth, display.pixelHeight, viewport, quality_.maxShortSide);
  CaptureOptions options{size.width, size.height, 60, aimd_->current()};

  PeerSession *peer = deps_.peer;
  // Per capture: the size last announced, so the viewer reconfigures its decoder on a change.
  auto announced = std::make_shared<Size>();
  auto frames = [peer, announced](EncodedFrame &&frame) {
    if (announced->width != frame.width || announced->height != frame.height) {
      *announced = {frame.width, frame.height};
      peer->SendControl({{"type", "selected"},
                         {"codec", "h264"},
                         {"width", frame.width},
                         {"height", frame.height},
                         {"source", {{"kind", "display"}}}});
    }
    peer->SendVideo(frame.unit, frame.captureUs);
  };
  auto post = deps_.post;
  auto stopped = [post, generation](std::string message) {
    post([generation, message](DesktopController &self) {
      if (self.generation_ != generation || !self.capture_) return;
      // Input goes with the picture: nothing reaches a PC the viewer cannot see.
      self.CloseActive();
      self.deps_.peer->SendControl({{"type", "error"}, {"code", "source_stopped"}, {"message", message}});
    });
  };
  std::string error;
  capture_ = deps_.platform->OpenDisplay(options, frames, stopped, error);
  if (!capture_) {
    SendError("source_unavailable", error.empty() ? "The screen of the streamed PC could not be captured." : error.c_str());
    return;
  }
  if (deps_.openInput) input_ = deps_.openInput();
  cursor_->Watch(deps_.platform->MainDisplay().width);
  shown_->store(true);
  ApplyAudio();
  if (deps_.publishing) deps_.publishing(hello_ ? hello_->viewerName : "", true);
}

void DesktopController::CloseActive() {
  // Input first: keys and buttons held on the PC are let go even if closing capture is slow.
  input_ = nullptr;
  shown_->store(false);
  if (audio_) {
    audio_->Close();
    audio_.reset();
  }
  if (!capture_) return;
  cursor_->Stop();
  capture_->Close();
  capture_.reset();
  if (deps_.publishing && !closed_) deps_.publishing(hello_ ? hello_->viewerName : "", false);
}

void DesktopController::SetQuality(const Quality &quality) {
  Quality previous = quality_;
  quality_ = quality;
  // A density remembered from a Mac does not apply: the picture follows the viewer's window.
  quality_.scale = std::nullopt;
  if (!capture_) return;
  switch (DisplayQualityChange(previous, quality_)) {
    case QualityChange::Reopen:
      OpenDesktop(++generation_);
      break;
    case QualityChange::Retune:
      aimd_->SetLimits(Limits());
      capture_->SetBitrate(aimd_->current());
      break;
    case QualityChange::None:
      break;
  }
}

void DesktopController::ReportEncoder() {
  auto now = std::chrono::steady_clock::now();
  if (now - lastEncoderReport_ < std::chrono::seconds(1)) return;
  lastEncoderReport_ = now;
  json report = {{"type", "encoder"}, {"bitrate", aimd_->current()}};
  if (link_) report["link"] = LinkName(*link_);
  deps_.peer->SendControl(report);
}

// The desktop's sound goes with its picture; the viewer's switch only gates it.
void DesktopController::ApplyAudio() {
  if (!capture_) return;
  bool wanted = audioChoice_.value_or(true);
  if (!wanted && audio_) {
    audio_->Close();
    audio_.reset();
  } else if (wanted && !audio_) {
    PeerSession *peer = deps_.peer;
    std::string error;
    audio_ = deps_.platform->OpenAudio([peer](std::vector<uint8_t> &&packet, double captureUs) { peer->SendAudio(packet, captureUs); },
                                       error);
  }
  deps_.peer->SendControl({{"type", "audio"}, {"enabled", audio_ != nullptr}});
}

void DesktopController::SendError(const char *code, const char *message) {
  deps_.peer->SendControl({{"type", "error"}, {"code", code}, {"message", message}});
}

bool DesktopController::RdpAllowed() {
  return !closed_ && desktopAllowed_ && PermitsRdp(deps_.peer->CurrentLink(), deps_.relayBitrateMbps, deps_.relayFileBytes);
}

// Opens rdp-v1 for a viewer just allowed the desktop, as publisherController.ts does on Windows. Not
// where Remote Desktop is off (the channel would only fail), nor on a relay whose limits RDP would
// slip past.
void DesktopController::OfferRdp() {
  RdpHost *host = deps_.platform->Rdp();
  if (rdp_ || !host || !RdpAllowed() || !host->Available()) return;
  if (!deps_.peer->OpenRdp()) return;
  rdpHost_ = host;
  PeerSession *peer = deps_.peer;
  auto post = deps_.post;
  RdpTunnel::Deps tunnel;
  tunnel.send = [peer](const std::vector<uint8_t> &frame) { return peer->SendRdp(frame); };
  tunnel.channelOpen = [peer] { return peer->RdpOpen(); };
  // The tunnel lives and dies with this controller, on its queue.
  tunnel.allowed = [this] { return RdpAllowed(); };
  tunnel.onSwitch = [this](bool active) { RdpSwitched(active); };
  tunnel.connect = [host](RdpSocket::Events events) { return host->Connect(std::move(events)); };
  tunnel.post = [post](std::function<void()> work) { post([work = std::move(work)](DesktopController &) { work(); }); };
  rdp_ = std::make_unique<RdpTunnel>(std::move(tunnel));
  // RDP-UDP only for a viewer that said it takes it: an older one would take the new track for video.
  if (hello_ && hello_->rdpUdp && peer->AddRdpUdp()) {
    RdpUdpRelay::Deps relay;
    relay.send = [peer](const uint8_t *data, size_t size) { return peer->SendRdpUdp(data, size); };
    relay.allowed = [this] { return RdpAllowed(); };
    relay.connect = [host](RdpDatagramSocket::Events events) { return host->ConnectUdp(std::move(events)); };
    relay.post = [post](std::function<void()> work) { post([work = std::move(work)](DesktopController &) { work(); }); };
    relay.log = deps_.log;
    rdpUdp_ = std::make_unique<RdpUdpRelay>(std::move(relay));
  }
  SendSources();
}

void DesktopController::RdpSwitched(bool active) {
  rdpActive_ = active;
  rdpHost_->Carrying(active);
  if (rdpUdp_) active ? rdpUdp_->Start() : rdpUdp_->Stop();
  if (active) {
    // Duplication has nothing to capture once the RDP sign-in takes the session off the console,
    // and RDP brings its own input, sound and clipboard.
    generation_++;
    CloseActive();
    if (deps_.publishing) deps_.publishing(hello_ ? hello_->viewerName : "", true);
    return;
  }
  if (!closed_) ResumeAfterRdp(++generation_, 0);
}

// The stream comes back once the service has handed the session back to the console, where it can be
// captured again; after 10 s it tries anyway, and the viewer can ask again.
void DesktopController::ResumeAfterRdp(uint64_t generation, int tries) {
  if (closed_ || rdpActive_ || generation != generation_) return;
  if (rdpHost_->AtConsole() || tries >= 40 || !deps_.postAfter) {
    OpenDesktop(generation);
    return;
  }
  std::weak_ptr<int> life = life_;
  deps_.postAfter(std::chrono::milliseconds(250), [life, generation, tries](DesktopController &self) {
    if (!life.expired()) self.ResumeAfterRdp(generation, tries + 1);
  });
}

}  // namespace lobe::stream
