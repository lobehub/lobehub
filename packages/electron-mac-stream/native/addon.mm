#include <napi.h>

#import <CoreGraphics/CoreGraphics.h>
#import <Foundation/Foundation.h>

#include <cmath>
#include <memory>
#include <string>

#import "Cursor.h"
#import "DisplayInput.h"
#import "DisplaySource.h"
#import "KeyCapture.h"
#import "WindowList.h"
#import "OpusEncoder.h"
#import "Pasteboard.h"
#import "ProcessTapSource.h"
#import "ScreenLock.h"
#import "SimulatorHID.h"
#import "SimulatorSource.h"
#import "VideoEncoder.h"

using namespace lobestream;

namespace {

// Frames waiting for the JS thread. A slow consumer drops frames (and forces a keyframe) instead of
// letting them pile up.
constexpr size_t kMaxQueuedFrames = 4;
// One second of 20 ms Opus packets; beyond that a stalled JS thread loses audio, not memory.
constexpr size_t kMaxQueuedAudioPackets = 50;
constexpr int kDefaultAudioBitrate = 64'000;

// Hands Opus packets to a JS callback as { data, captureUs }; drops them while the queue is full.
class AudioDelivery {
 public:
  void Open(Napi::Env env, Napi::Function callback) {
    tsfn_ = Napi::ThreadSafeFunction::New(env, callback, "lobestream-audio", kMaxQueuedAudioPackets, 1);
    open_ = true;
  }

  void Deliver(EncodedAudio &&packet) {
    auto *payload = new EncodedAudio(std::move(packet));
    napi_status status = tsfn_.NonBlockingCall(payload, [](Napi::Env env, Napi::Function callback, EncodedAudio *data) {
      std::unique_ptr<EncodedAudio> owned(data);
      if (!env || !callback) return;
      Napi::Object out = Napi::Object::New(env);
      out.Set("data", Napi::Buffer<uint8_t>::Copy(env, owned->data.data(), owned->data.size()));
      out.Set("captureUs", owned->captureUs);
      callback.Call({out});
    });
    if (status != napi_ok) {
      delete payload;
      dropped_++;
    }
  }

  void Release() {
    if (open_) tsfn_.Release();
    open_ = false;
  }

  uint64_t dropped() const { return dropped_.load(); }

 private:
  Napi::ThreadSafeFunction tsfn_;
  std::atomic<uint64_t> dropped_{0};
  bool open_ = false;
};

void SetAudioStats(Napi::Object out, const OpusEncoder *encoder, const AudioDelivery &delivery) {
  out.Set("audioPackets", encoder ? encoder->packets() : 0);
  out.Set("audioDropped", (double)delivery.dropped());
  // -Infinity does not survive JSON; no level yet reads as null.
  double level = encoder ? encoder->levelDb() : -INFINITY;
  out.Set("audioLevelDb", std::isfinite(level) ? Napi::Value(Napi::Number::New(out.Env(), level))
                                               : Napi::Value(out.Env().Null()));
}

std::string GetString(const Napi::Object &object, const char *key, const std::string &fallback = "") {
  Napi::Value value = object.Get(key);
  return value.IsString() ? value.As<Napi::String>().Utf8Value() : fallback;
}

double GetNumber(const Napi::Object &object, const char *key, double fallback) {
  Napi::Value value = object.Get(key);
  return value.IsNumber() ? value.As<Napi::Number>().DoubleValue() : fallback;
}

bool GetBool(const Napi::Object &object, const char *key, bool fallback) {
  Napi::Value value = object.Get(key);
  return value.IsBoolean() ? value.As<Napi::Boolean>().Value() : fallback;
}

// Electron's V8 memory cage forbids external buffers (napi_no_external_buffers_allowed), so the
// bytes are copied into a JS-owned buffer; an encoded frame is tens of kilobytes.
Napi::Buffer<uint8_t> ToBuffer(Napi::Env env, const std::vector<uint8_t> &bytes) {
  return Napi::Buffer<uint8_t>::Copy(env, bytes.data(), bytes.size());
}

void EmitJson(Napi::ThreadSafeFunction &tsfn, NSDictionary *event) {
  NSData *json = [NSJSONSerialization dataWithJSONObject:event options:0 error:nil];
  if (!json) return;
  auto *text = new std::string((const char *)json.bytes, json.length);
  napi_status status = tsfn.NonBlockingCall(text, [](Napi::Env env, Napi::Function callback, std::string *data) {
    std::unique_ptr<std::string> owned(data);
    if (env && callback) callback.Call({Napi::String::New(env, *owned)});
  });
  if (status != napi_ok) delete text;
}

// Captures one source (a Simulator or the main display) and encodes it.
class VideoStream : public Napi::ObjectWrap<VideoStream> {
 public:
  static void Init(Napi::Env env, Napi::Object exports) {
    Napi::Function fn = DefineClass(env, "VideoStream",
                                    {
                                        InstanceMethod("requestKeyframe", &VideoStream::RequestKeyframe),
                                        InstanceMethod("setBitrate", &VideoStream::SetBitrate),
                                        InstanceMethod("stats", &VideoStream::Stats),
                                        InstanceMethod("close", &VideoStream::Close),
                                    });
    exports.Set("VideoStream", fn);
  }

  // new VideoStream(options, onFrame, onEvent, onAudio?); options.kind is 'simulator' (udid,
  // developerDir) or 'display' (width, height). A display stream given onAudio also captures what
  // the Mac plays, as Opus packets.
  VideoStream(const Napi::CallbackInfo &info) : Napi::ObjectWrap<VideoStream>(info) {
    Napi::Env env = info.Env();
    if (info.Length() < 3 || !info[0].IsObject() || !info[1].IsFunction() || !info[2].IsFunction()) {
      Napi::TypeError::New(env, "VideoStream(options, onFrame, onEvent)").ThrowAsJavaScriptException();
      return;
    }
    Napi::Object options = info[0].As<Napi::Object>();
    EncoderConfig config;
    config.codec = GetString(options, "codec", "h264") == "hevc" ? Codec::HEVC : Codec::H264;
    config.lowLatency = GetBool(options, "lowLatency", true);
    config.bitrate = (int)GetNumber(options, "bitrate", 8'000'000);
    config.expectedFrameRate = (int)GetNumber(options, "frameRate", 60);

    std::string error;
    std::string kind = GetString(options, "kind");
    if (kind == "display" || kind == "window") {
      int width = (int)GetNumber(options, "width", 0);
      int height = (int)GetNumber(options, "height", 0);
      uint32_t windowId = kind == "window" ? (uint32_t)GetNumber(options, "windowId", 0) : 0;
      if (width < 2 || height < 2 || (kind == "window" && windowId == 0)) {
        Napi::TypeError::New(env, "display and window streams need a width and height, windows an id")
            .ThrowAsJavaScriptException();
        return;
      }
      auto display = std::make_unique<DisplaySource>(width, height, windowId);
      if (info.Length() > 3 && info[3].IsFunction()) {
        audioEncoder_ = std::make_unique<OpusEncoder>(
            (int)GetNumber(options, "audioBitrate", kDefaultAudioBitrate),
            [this](EncodedAudio &&packet) { audio_.Deliver(std::move(packet)); });
        if (!audioEncoder_->Init(&error)) {
          Napi::Error::New(env, error).ThrowAsJavaScriptException();
          return;
        }
        audio_.Open(env, info[3].As<Napi::Function>());
        OpusEncoder *encoder = audioEncoder_.get();
        display->SetAudioHandler([encoder](const float *pcm, size_t frames, double captureUs) {
          encoder->Push(pcm, frames, captureUs);
        });
      }
      source_ = std::move(display);
    } else {
      source_.reset(SimulatorSource::Open(GetString(options, "udid"),
                                          GetString(options, "developerDir", "/Applications/Xcode.app/Contents/Developer"),
                                          &error));
      if (!source_) {
        Napi::Error::New(env, error).ThrowAsJavaScriptException();
        return;
      }
    }

    frameTsfn_ = Napi::ThreadSafeFunction::New(env, info[1].As<Napi::Function>(), "lobestream-frames",
                                               kMaxQueuedFrames, 1);
    eventTsfn_ = Napi::ThreadSafeFunction::New(env, info[2].As<Napi::Function>(), "lobestream-events", 0, 1);

    encoder_ = std::make_unique<VideoEncoder>(config, [this](EncodedFrame &&frame) { DeliverFrame(std::move(frame)); });

    VideoEncoder *encoder = encoder_.get();
    bool started = source_->Start(
        [encoder](CVPixelBufferRef pixelBuffer, double captureUs) { encoder->Encode(pixelBuffer, captureUs); },
        [this](NSDictionary *event) { DeliverEvent(event); }, &error);
    if (!started) {
      Shutdown();
      Napi::Error::New(env, error).ThrowAsJavaScriptException();
    }
  }

  ~VideoStream() override { Shutdown(); }

 private:
  void DeliverFrame(EncodedFrame &&frame) {
    auto *payload = new EncodedFrame(std::move(frame));
    napi_status status = frameTsfn_.NonBlockingCall(payload, [](Napi::Env env, Napi::Function callback,
                                                                EncodedFrame *data) {
      std::unique_ptr<EncodedFrame> owned(data);
      if (!env || !callback) return;
      Napi::Object out = Napi::Object::New(env);
      out.Set("data", ToBuffer(env, owned->data));
      out.Set("key", owned->key);
      out.Set("captureUs", owned->captureUs);
      out.Set("encodedUs", owned->encodedUs);
      out.Set("width", owned->width);
      out.Set("height", owned->height);
      if (!owned->paramSets.empty()) {
        Napi::Array sets = Napi::Array::New(env, owned->paramSets.size());
        for (size_t i = 0; i < owned->paramSets.size(); i++) sets.Set(i, ToBuffer(env, owned->paramSets[i]));
        out.Set("paramSets", sets);
      }
      callback.Call({out});
    });
    if (status != napi_ok) {
      delete payload;
      droppedQueue_++;
      // The receiver has a gap now; only a keyframe lets it resume.
      if (encoder_) encoder_->RequestKeyframe();
    }
  }

  void DeliverEvent(NSDictionary *event) { EmitJson(eventTsfn_, event); }

  void Shutdown() {
    if (closed_) return;
    closed_ = true;
    if (source_) source_->Stop();      // no more Encode() calls after this
    if (encoder_) encoder_->Close();   // flushes; no more DeliverFrame() after this
    if (frameTsfn_) frameTsfn_.Release();
    if (eventTsfn_) eventTsfn_.Release();
    audio_.Release();
  }

  Napi::Value RequestKeyframe(const Napi::CallbackInfo &info) {
    if (encoder_ && !closed_) {
      encoder_->RequestKeyframe();
      source_->Refresh();
    }
    return info.Env().Undefined();
  }

  Napi::Value SetBitrate(const Napi::CallbackInfo &info) {
    if (encoder_ && !closed_ && info.Length() > 0 && info[0].IsNumber())
      encoder_->SetBitrate(info[0].As<Napi::Number>().Int32Value());
    return info.Env().Undefined();
  }

  Napi::Value Stats(const Napi::CallbackInfo &info) {
    Napi::Object out = Napi::Object::New(info.Env());
    out.Set("encoderDropped", encoder_ ? encoder_->droppedFrames() : 0);
    out.Set("encoderErrors", encoder_ ? encoder_->outputErrors() : 0);
    out.Set("lastEncoderStatus", encoder_ ? encoder_->lastErrorStatus() : 0);
    out.Set("queueDropped", (double)droppedQueue_.load());
    SetAudioStats(out, audioEncoder_.get(), audio_);
    return out;
  }

  Napi::Value Close(const Napi::CallbackInfo &info) {
    Shutdown();
    return info.Env().Undefined();
  }

  std::unique_ptr<FrameSource> source_;
  std::unique_ptr<VideoEncoder> encoder_;
  // Declared after source_: the source is stopped (no more PCM) before the encoder goes.
  std::unique_ptr<OpusEncoder> audioEncoder_;
  AudioDelivery audio_;
  Napi::ThreadSafeFunction frameTsfn_;
  Napi::ThreadSafeFunction eventTsfn_;
  std::atomic<uint64_t> droppedQueue_{0};
  bool closed_ = false;
};

KeyState ParseKeyState(const Napi::Value &value) {
  return value.IsString() && value.As<Napi::String>().Utf8Value() == "up" ? KeyState::Up : KeyState::Down;
}

// new SimulatorInput(options, onEvent)
class SimulatorInput : public Napi::ObjectWrap<SimulatorInput> {
 public:
  static void Init(Napi::Env env, Napi::Object exports) {
    Napi::Function fn = DefineClass(env, "SimulatorInput",
                                    {
                                        InstanceMethod("touch", &SimulatorInput::Touch),
                                        InstanceMethod("button", &SimulatorInput::Button),
                                        InstanceMethod("key", &SimulatorInput::Key),
                                        InstanceMethod("hinge", &SimulatorInput::Hinge),
                                        InstanceMethod("close", &SimulatorInput::Close),
                                    });
    exports.Set("SimulatorInput", fn);
  }

  SimulatorInput(const Napi::CallbackInfo &info) : Napi::ObjectWrap<SimulatorInput>(info) {
    Napi::Env env = info.Env();
    if (info.Length() < 2 || !info[0].IsObject() || !info[1].IsFunction()) {
      Napi::TypeError::New(env, "SimulatorInput(options, onEvent)").ThrowAsJavaScriptException();
      return;
    }
    Napi::Object options = info[0].As<Napi::Object>();
    eventTsfn_ = Napi::ThreadSafeFunction::New(env, info[1].As<Napi::Function>(), "lobestream-hid-events", 0, 1);
    std::string error;
    hid_.reset(SimulatorHID::Open(GetString(options, "udid"),
                                  GetString(options, "developerDir", "/Applications/Xcode.app/Contents/Developer"),
                                  [this](NSDictionary *event) { EmitJson(eventTsfn_, event); }, &error));
    if (!hid_) {
      eventTsfn_.Release();
      closed_ = true;
      Napi::Error::New(env, error).ThrowAsJavaScriptException();
    }
  }

  ~SimulatorInput() override { Shutdown(); }

 private:
  void Shutdown() {
    if (closed_) return;
    closed_ = true;
    if (hid_) hid_->Close();
    eventTsfn_.Release();
  }

  // touch(phase: 'down'|'move'|'up', points: {x, y}[], screenId?)
  Napi::Value Touch(const Napi::CallbackInfo &info) {
    if (closed_ || info.Length() < 2 || !info[0].IsString() || !info[1].IsArray()) return info.Env().Undefined();
    std::string phaseName = info[0].As<Napi::String>().Utf8Value();
    TouchPhase phase = phaseName == "down" ? TouchPhase::Down : phaseName == "up" ? TouchPhase::Up : TouchPhase::Move;
    Napi::Array array = info[1].As<Napi::Array>();
    std::vector<TouchPoint> points;
    for (uint32_t i = 0; i < array.Length() && i < 2; i++) {
      Napi::Value item = array.Get(i);
      if (!item.IsObject()) continue;
      Napi::Object point = item.As<Napi::Object>();
      points.push_back({GetNumber(point, "x", 0), GetNumber(point, "y", 0)});
    }
    uint32_t screenId = info.Length() > 2 && info[2].IsNumber() ? info[2].As<Napi::Number>().Uint32Value() : 0;
    hid_->Touch(phase, std::move(points), screenId);
    return info.Env().Undefined();
  }

  // hinge(degrees)
  Napi::Value Hinge(const Napi::CallbackInfo &info) {
    if (!closed_ && info.Length() > 0 && info[0].IsNumber())
      hid_->Hinge(info[0].As<Napi::Number>().DoubleValue());
    return info.Env().Undefined();
  }

  // button(usagePage, usageCode, 'down'|'up')
  Napi::Value Button(const Napi::CallbackInfo &info) {
    if (closed_ || info.Length() < 3 || !info[0].IsNumber() || !info[1].IsNumber()) return info.Env().Undefined();
    hid_->Button((uint16_t)info[0].As<Napi::Number>().Uint32Value(), (uint16_t)info[1].As<Napi::Number>().Uint32Value(),
                 ParseKeyState(info[2]));
    return info.Env().Undefined();
  }

  // key(usage, 'down'|'up')
  Napi::Value Key(const Napi::CallbackInfo &info) {
    if (closed_ || info.Length() < 2 || !info[0].IsNumber()) return info.Env().Undefined();
    hid_->Key((uint16_t)info[0].As<Napi::Number>().Uint32Value(), ParseKeyState(info[1]));
    return info.Env().Undefined();
  }

  Napi::Value Close(const Napi::CallbackInfo &info) {
    Shutdown();
    return info.Env().Undefined();
  }

  std::unique_ptr<SimulatorHID> hid_;
  Napi::ThreadSafeFunction eventTsfn_;
  bool closed_ = false;
};

// new AudioTap({ rootPid, audioBitrate? }, onPacket, onEvent): the sound of one process tree (a
// Simulator) as Opus packets.
class AudioTap : public Napi::ObjectWrap<AudioTap> {
 public:
  static void Init(Napi::Env env, Napi::Object exports) {
    Napi::Function fn = DefineClass(env, "AudioTap",
                                    {
                                        InstanceMethod("stats", &AudioTap::Stats),
                                        InstanceMethod("close", &AudioTap::Close),
                                    });
    exports.Set("AudioTap", fn);
  }

  AudioTap(const Napi::CallbackInfo &info) : Napi::ObjectWrap<AudioTap>(info) {
    Napi::Env env = info.Env();
    if (info.Length() < 3 || !info[0].IsObject() || !info[1].IsFunction() || !info[2].IsFunction()) {
      Napi::TypeError::New(env, "AudioTap(options, onPacket, onEvent)").ThrowAsJavaScriptException();
      return;
    }
    Napi::Object options = info[0].As<Napi::Object>();
    pid_t rootPid = (pid_t)GetNumber(options, "rootPid", 0);
    if (rootPid <= 1) {
      Napi::TypeError::New(env, "AudioTap needs the rootPid of a process tree").ThrowAsJavaScriptException();
      return;
    }
    std::string error;
    encoder_ = std::make_unique<OpusEncoder>((int)GetNumber(options, "audioBitrate", kDefaultAudioBitrate),
                                             [this](EncodedAudio &&packet) { audio_.Deliver(std::move(packet)); });
    if (!encoder_->Init(&error)) {
      Napi::Error::New(env, error).ThrowAsJavaScriptException();
      return;
    }
    audio_.Open(env, info[1].As<Napi::Function>());
    eventTsfn_ = Napi::ThreadSafeFunction::New(env, info[2].As<Napi::Function>(), "lobestream-tap-events", 0, 1);
    source_ = std::make_unique<ProcessTapSource>(rootPid);
    OpusEncoder *encoder = encoder_.get();
    bool started = source_->Start([encoder](const float *pcm, size_t frames,
                                            double captureUs) { encoder->Push(pcm, frames, captureUs); },
                                  [this](NSDictionary *event) { EmitJson(eventTsfn_, event); }, &error);
    if (!started) {
      Shutdown();
      Napi::Error::New(env, error).ThrowAsJavaScriptException();
    }
  }

  ~AudioTap() override { Shutdown(); }

 private:
  void Shutdown() {
    if (closed_) return;
    closed_ = true;
    if (source_) source_->Stop();  // no more PCM, so no more packets, after this
    audio_.Release();
    if (eventTsfn_) eventTsfn_.Release();
  }

  Napi::Value Stats(const Napi::CallbackInfo &info) {
    Napi::Object out = Napi::Object::New(info.Env());
    SetAudioStats(out, encoder_.get(), audio_);
    return out;
  }

  Napi::Value Close(const Napi::CallbackInfo &info) {
    Shutdown();
    return info.Env().Undefined();
  }

  std::unique_ptr<OpusEncoder> encoder_;
  std::unique_ptr<ProcessTapSource> source_;
  AudioDelivery audio_;
  Napi::ThreadSafeFunction eventTsfn_;
  bool closed_ = false;
};

// new KeyCapture(): takes every key from macOS for this app until close(); throws without permission.
class KeyCaptureWrap : public Napi::ObjectWrap<KeyCaptureWrap> {
 public:
  static void Init(Napi::Env env, Napi::Object exports) {
    Napi::Function fn = DefineClass(env, "KeyCapture", {InstanceMethod("close", &KeyCaptureWrap::Close)});
    exports.Set("KeyCapture", fn);
  }

  KeyCaptureWrap(const Napi::CallbackInfo &info) : Napi::ObjectWrap<KeyCaptureWrap>(info) {
    std::string error;
    if (!capture_.Start(&error)) Napi::Error::New(info.Env(), error).ThrowAsJavaScriptException();
  }

 private:
  Napi::Value Close(const Napi::CallbackInfo &info) {
    capture_.Stop();
    return info.Env().Undefined();
  }

  KeyCapture capture_;
};

// keyCapturePermissions(): what taking the keyboard needs, checked without prompting.
Napi::Value KeyCapturePermissionsJs(const Napi::CallbackInfo &info) {
  Napi::Object out = Napi::Object::New(info.Env());
  out.Set("inputMonitoring", KeyCapture::HasListenAccess());
  out.Set("accessibility", KeyCapture::HasPostAccess());
  return out;
}

Napi::Value RequestKeyCapturePermissionsJs(const Napi::CallbackInfo &info) {
  KeyCapture::RequestAccess();
  return KeyCapturePermissionsJs(info);
}

// new DisplayInput(); every method runs on the JS thread.
class DisplayInputWrap : public Napi::ObjectWrap<DisplayInputWrap> {
 public:
  static void Init(Napi::Env env, Napi::Object exports) {
    Napi::Function fn = DefineClass(env, "DisplayInput",
                                    {
                                        InstanceMethod("move", &DisplayInputWrap::Move),
                                        InstanceMethod("button", &DisplayInputWrap::Button),
                                        InstanceMethod("wheel", &DisplayInputWrap::Wheel),
                                        InstanceMethod("key", &DisplayInputWrap::Key),
                                        InstanceMethod("close", &DisplayInputWrap::Close),
                                    });
    exports.Set("DisplayInput", fn);
  }

  // new DisplayInput({ coordinates?: 'main-display' | 'global' })
  DisplayInputWrap(const Napi::CallbackInfo &info) : Napi::ObjectWrap<DisplayInputWrap>(info) {
    if (info.Length() < 1 || !info[0].IsObject()) return;
    Napi::Value coordinates = info[0].As<Napi::Object>().Get("coordinates");
    if (coordinates.IsString() && coordinates.As<Napi::String>().Utf8Value() == "global") input_.UseGlobalPoints();
  }

 private:
  static double Arg(const Napi::CallbackInfo &info, size_t index) {
    return info.Length() > index && info[index].IsNumber() ? info[index].As<Napi::Number>().DoubleValue() : 0;
  }

  // move(x, y)
  Napi::Value Move(const Napi::CallbackInfo &info) {
    input_.MouseMove(Arg(info, 0), Arg(info, 1));
    return info.Env().Undefined();
  }

  // button('left'|'right'|'middle', 'down'|'up', x, y)
  Napi::Value Button(const Napi::CallbackInfo &info) {
    if (info.Length() < 4 || !info[0].IsString()) return info.Env().Undefined();
    std::string name = info[0].As<Napi::String>().Utf8Value();
    MouseButton button = name == "right" ? MouseButton::Right : name == "middle" ? MouseButton::Middle : MouseButton::Left;
    input_.MouseButtonEvent(button, ParseKeyState(info[1]) == KeyState::Down, Arg(info, 2), Arg(info, 3));
    return info.Env().Undefined();
  }

  // wheel(dx, dy, x, y)
  Napi::Value Wheel(const Napi::CallbackInfo &info) {
    input_.Wheel(Arg(info, 0), Arg(info, 1), Arg(info, 2), Arg(info, 3));
    return info.Env().Undefined();
  }

  // key(macKeyCode, 'down'|'up')
  Napi::Value Key(const Napi::CallbackInfo &info) {
    if (info.Length() < 2 || !info[0].IsNumber()) return info.Env().Undefined();
    input_.Key((uint16_t)info[0].As<Napi::Number>().Uint32Value(), ParseKeyState(info[1]) == KeyState::Down);
    return info.Env().Undefined();
  }

  Napi::Value Close(const Napi::CallbackInfo &info) {
    input_.Close();
    return info.Env().Undefined();
  }

  DisplayInput input_;
};

// mainDisplay(): { x, y, width, height } in points and { pixelWidth, pixelHeight }.
Napi::Value MainDisplay(const Napi::CallbackInfo &info) {
  DisplayInfo display = MainDisplayInfo();
  Napi::Object out = Napi::Object::New(info.Env());
  out.Set("x", display.x);
  out.Set("y", display.y);
  out.Set("width", display.width);
  out.Set("height", display.height);
  out.Set("pixelWidth", display.pixelWidth);
  out.Set("pixelHeight", display.pixelHeight);
  return out;
}

Napi::Object FrameToJs(Napi::Env env, CGRect frame) {
  Napi::Object out = Napi::Object::New(env);
  out.Set("x", frame.origin.x);
  out.Set("y", frame.origin.y);
  out.Set("width", frame.size.width);
  out.Set("height", frame.size.height);
  return out;
}

// listWindows(): [{ id, pid, app, bundleId, title, frame }] front to back; throws when it cannot list.
Napi::Value ListWindowsJs(const Napi::CallbackInfo &info) {
  Napi::Env env = info.Env();
  std::string error;
  std::vector<WindowInfo> windows = ListWindows(&error);
  if (!error.empty()) {
    Napi::Error::New(env, error).ThrowAsJavaScriptException();
    return env.Undefined();
  }
  Napi::Array out = Napi::Array::New(env, windows.size());
  for (size_t i = 0; i < windows.size(); i++) {
    Napi::Object window = Napi::Object::New(env);
    window.Set("id", windows[i].id);
    window.Set("pid", windows[i].pid);
    window.Set("app", windows[i].app);
    window.Set("bundleId", windows[i].bundleId);
    window.Set("title", windows[i].title);
    window.Set("frame", FrameToJs(env, windows[i].frame));
    out.Set(i, window);
  }
  return out;
}

// Fetch the title only for the periodic check, never for each pointer event.
Napi::Value WindowFrameJs(const Napi::CallbackInfo &info) {
  Napi::Env env = info.Env();
  CGRect frame;
  std::optional<std::string> title;
  const bool includeTitle = info.Length() > 1 && info[1].ToBoolean().Value();
  if (info.Length() < 1 || !info[0].IsNumber() ||
      !WindowFrame(info[0].As<Napi::Number>().Uint32Value(), &frame, includeTitle ? &title : nullptr))
    return env.Null();
  Napi::Object result = FrameToJs(env, frame);
  if (title) result.Set("title", *title);
  return result;
}

// windowAtPoint(x, y): { id, app, frame } of the window on top at that global point, or null.
Napi::Value WindowAtPointJs(const Napi::CallbackInfo &info) {
  Napi::Env env = info.Env();
  if (info.Length() < 2 || !info[0].IsNumber() || !info[1].IsNumber()) return env.Null();
  WindowInfo window;
  const CGPoint point = CGPointMake(info[0].As<Napi::Number>().DoubleValue(),
                                    info[1].As<Napi::Number>().DoubleValue());
  if (!WindowAtPoint(point, &window)) return env.Null();
  Napi::Object result = Napi::Object::New(env);
  result.Set("id", window.id);
  result.Set("app", window.app);
  result.Set("frame", FrameToJs(env, window.frame));
  return result;
}

// focusWindow(id): whether the window was raised with its app brought to the front.
Napi::Value FocusWindowJs(const Napi::CallbackInfo &info) {
  Napi::Env env = info.Env();
  if (info.Length() < 1 || !info[0].IsNumber()) return Napi::Boolean::New(env, false);
  return Napi::Boolean::New(env, FocusWindow(info[0].As<Napi::Number>().Uint32Value()));
}

std::string PasteboardName(const Napi::CallbackInfo &info, size_t index) {
  return info.Length() > index && info[index].IsString() ? info[index].As<Napi::String>().Utf8Value() : "";
}

// readPasteboard(name?), readSyncablePasteboard(name?): { mime, data } or null.
template <bool (*Read)(const std::string &, PasteboardContent *)>
Napi::Value ReadPasteboardJs(const Napi::CallbackInfo &info) {
  Napi::Env env = info.Env();
  PasteboardContent content;
  if (!Read(PasteboardName(info, 0), &content)) return env.Null();
  Napi::Object out = Napi::Object::New(env);
  out.Set("mime", content.mime);
  out.Set("data", ToBuffer(env, content.data));
  return out;
}

Napi::Value PasteboardChangeCountJs(const Napi::CallbackInfo &info) {
  return Napi::Number::New(info.Env(), PasteboardChangeCount(PasteboardName(info, 0)));
}

Napi::Value PasteboardReadsSilentlyJs(const Napi::CallbackInfo &info) {
  return Napi::Boolean::New(info.Env(), PasteboardReadsSilently(PasteboardName(info, 0)));
}

// writePasteboard(mime, data, name?, currentHostOnly?): whether it was written.
Napi::Value WritePasteboardJs(const Napi::CallbackInfo &info) {
  Napi::Env env = info.Env();
  if (info.Length() < 2 || !info[0].IsString() || !info[1].IsTypedArray()) {
    Napi::TypeError::New(env, "writePasteboard(mime, data, name?, currentHostOnly?)").ThrowAsJavaScriptException();
    return env.Undefined();
  }
  Napi::Uint8Array data = info[1].As<Napi::Uint8Array>();
  bool current_host_only = info.Length() > 3 && info[3].ToBoolean().Value();
  return Napi::Boolean::New(env, WritePasteboard(PasteboardName(info, 2), info[0].As<Napi::String>().Utf8Value(),
                                                 data.Data(), data.ByteLength(), current_host_only));
}

// displayPermissions(): what this process holds, checked without prompting.
Napi::Value DisplayPermissions(const Napi::CallbackInfo &info) {
  Napi::Object out = Napi::Object::New(info.Env());
  out.Set("accessibility", DisplayInput::HasAccessibilityAccess());
  out.Set("screenRecording", HasScreenRecordingAccess());
  return out;
}

// requestDisplayPermissions(): asks for whichever of the two is missing, which also lists the app
// in System Settings so the user can turn it on; returns what this process holds afterwards.
Napi::Value RequestDisplayPermissions(const Napi::CallbackInfo &info) {
  Napi::Object out = Napi::Object::New(info.Env());
  out.Set("accessibility",
          DisplayInput::HasAccessibilityAccess() || DisplayInput::RequestAccessibilityAccess());
  out.Set("screenRecording", HasScreenRecordingAccess() || RequestScreenRecordingAccess());
  return out;
}

Napi::Value ScreenLockedJs(const Napi::CallbackInfo &info) {
  return Napi::Boolean::New(info.Env(), IsScreenLocked());
}

Napi::Value DisplayAsleepJs(const Napi::CallbackInfo &info) {
  return Napi::Boolean::New(info.Env(), CGDisplayIsAsleep(CGMainDisplayID()));
}

Napi::Value DeclareUserActivityJs(const Napi::CallbackInfo &info) {
  return Napi::Boolean::New(info.Env(), DeclareUserActivity());
}

Napi::Value TypeTextJs(const Napi::CallbackInfo &info) {
  if (info.Length() > 0 && info[0].IsString()) TypeText(info[0].As<Napi::String>().Utf8Value());
  return info.Env().Undefined();
}

Napi::Value TapKeyJs(const Napi::CallbackInfo &info) {
  if (info.Length() > 0 && info[0].IsNumber()) TapKey((uint16_t)info[0].As<Napi::Number>().Uint32Value());
  return info.Env().Undefined();
}

// currentCursor(knownHash?): { hash, hotX, hotY, width, height, png? } in points; png only when the
// shape differs from knownHash. null when no cursor can be read.
Napi::Value CurrentCursorJs(const Napi::CallbackInfo &info) {
  Napi::Env env = info.Env();
  std::string known = info.Length() > 0 && info[0].IsString() ? info[0].As<Napi::String>().Utf8Value() : "";
  CursorShape shape;
  if (!ReadCurrentCursor(known, &shape)) return env.Null();
  Napi::Object out = Napi::Object::New(env);
  out.Set("hash", shape.hash);
  out.Set("hotX", shape.hotX);
  out.Set("hotY", shape.hotY);
  out.Set("width", shape.width);
  out.Set("height", shape.height);
  if (!shape.png.empty()) out.Set("png", Napi::Buffer<uint8_t>::Copy(env, shape.png.data(), shape.png.size()));
  return out;
}

Napi::Value LockScreenJs(const Napi::CallbackInfo &info) {
  return Napi::Boolean::New(info.Env(), LockScreen());
}

}  // namespace

Napi::Object Init(Napi::Env env, Napi::Object exports) {
  VideoStream::Init(env, exports);
  SimulatorInput::Init(env, exports);
  DisplayInputWrap::Init(env, exports);
  AudioTap::Init(env, exports);
  KeyCaptureWrap::Init(env, exports);
  exports.Set("keyCapturePermissions", Napi::Function::New(env, KeyCapturePermissionsJs));
  exports.Set("requestKeyCapturePermissions", Napi::Function::New(env, RequestKeyCapturePermissionsJs));
  exports.Set("mainDisplay", Napi::Function::New(env, MainDisplay));
  exports.Set("listWindows", Napi::Function::New(env, ListWindowsJs));
  exports.Set("windowFrame", Napi::Function::New(env, WindowFrameJs));
  exports.Set("windowAtPoint", Napi::Function::New(env, WindowAtPointJs));
  exports.Set("focusWindow", Napi::Function::New(env, FocusWindowJs));
  exports.Set("displayPermissions", Napi::Function::New(env, DisplayPermissions));
  exports.Set("requestDisplayPermissions", Napi::Function::New(env, RequestDisplayPermissions));
  exports.Set("readPasteboard", Napi::Function::New(env, ReadPasteboardJs<ReadPasteboard>));
  exports.Set("readSyncablePasteboard", Napi::Function::New(env, ReadPasteboardJs<ReadSyncablePasteboard>));
  exports.Set("pasteboardChangeCount", Napi::Function::New(env, PasteboardChangeCountJs));
  exports.Set("pasteboardReadsSilently", Napi::Function::New(env, PasteboardReadsSilentlyJs));
  exports.Set("writePasteboard", Napi::Function::New(env, WritePasteboardJs));
  exports.Set("screenLocked", Napi::Function::New(env, ScreenLockedJs));
  exports.Set("displayAsleep", Napi::Function::New(env, DisplayAsleepJs));
  exports.Set("declareUserActivity", Napi::Function::New(env, DeclareUserActivityJs));
  exports.Set("typeText", Napi::Function::New(env, TypeTextJs));
  exports.Set("tapKey", Napi::Function::New(env, TapKeyJs));
  exports.Set("lockScreen", Napi::Function::New(env, LockScreenJs));
  exports.Set("currentCursor", Napi::Function::New(env, CurrentCursorJs));
  return exports;
}

NODE_API_MODULE(lobehub_mac_stream, Init)
