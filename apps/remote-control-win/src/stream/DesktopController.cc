#include "stream/DesktopController.h"

#include <memory>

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
}

DesktopController::~DesktopController() { Close(); }

void DesktopController::Close() {
  if (closed_) return;
  closed_ = true;
  generation_++;
  CloseActive();
}

void DesktopController::OnControl(const ControlMessage &message) {
  if (closed_) return;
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
  } else if (std::holds_alternative<control::Audio>(message)) {
    // No sound from Windows yet.
    if (capture_) deps_.peer->SendControl({{"type", "audio"}, {"enabled", false}});
  } else if (std::holds_alternative<control::Unlock>(message)) {
    deps_.peer->SendControl({{"type", "unlock-result"}, {"outcome", "not_allowed"}});
  }
}

void DesktopController::OnInput(const InputMessage &message) {
  if (!closed_ && input_) input_(message);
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
  deps_.peer->SendControl({{"type", "sources"},
                           {"display", {{"available", true}}},
                           {"platform", "win32"},
                           {"quality", true},
                           {"scale", true},
                           {"simulators", json::array()}});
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
  deps_.peer->SendControl({{"type", "audio"}, {"enabled", false}});
  if (deps_.publishing) deps_.publishing(hello_ ? hello_->viewerName : "", true);
}

void DesktopController::CloseActive() {
  // Input first: keys and buttons held on the PC are let go even if closing capture is slow.
  input_ = nullptr;
  if (!capture_) return;
  cursor_->Stop();
  capture_->Close();
  capture_.reset();
  if (deps_.publishing && !closed_) deps_.publishing(hello_ ? hello_->viewerName : "", false);
}

void DesktopController::SetQuality(const Quality &quality) {
  Quality previous = quality_;
  quality_ = quality;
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

void DesktopController::SendError(const char *code, const char *message) {
  deps_.peer->SendControl({{"type", "error"}, {"code", code}, {"message", message}});
}

}  // namespace lobe::stream
