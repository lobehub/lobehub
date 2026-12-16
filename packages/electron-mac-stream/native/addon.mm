#include <napi.h>

#import <Foundation/Foundation.h>

#include <memory>
#include <string>

#import "SimulatorHID.h"
#import "SimulatorSource.h"
#import "VideoEncoder.h"

using namespace lobestream;

namespace {

// Frames waiting for the JS thread. A slow consumer drops frames (and forces a keyframe) instead of
// letting them pile up.
constexpr size_t kMaxQueuedFrames = 4;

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

class SimulatorStream : public Napi::ObjectWrap<SimulatorStream> {
 public:
  static Napi::FunctionReference constructor;

  static void Init(Napi::Env env, Napi::Object exports) {
    Napi::Function fn = DefineClass(env, "SimulatorStream",
                                    {
                                        InstanceMethod("requestKeyframe", &SimulatorStream::RequestKeyframe),
                                        InstanceMethod("setBitrate", &SimulatorStream::SetBitrate),
                                        InstanceMethod("stats", &SimulatorStream::Stats),
                                        InstanceMethod("close", &SimulatorStream::Close),
                                    });
    constructor = Napi::Persistent(fn);
    constructor.SuppressDestruct();
    exports.Set("SimulatorStream", fn);
  }

  // new SimulatorStream(options, onFrame, onEvent)
  SimulatorStream(const Napi::CallbackInfo &info) : Napi::ObjectWrap<SimulatorStream>(info) {
    Napi::Env env = info.Env();
    if (info.Length() < 3 || !info[0].IsObject() || !info[1].IsFunction() || !info[2].IsFunction()) {
      Napi::TypeError::New(env, "SimulatorStream(options, onFrame, onEvent)").ThrowAsJavaScriptException();
      return;
    }
    Napi::Object options = info[0].As<Napi::Object>();
    std::string udid = GetString(options, "udid");
    std::string developerDir = GetString(options, "developerDir", "/Applications/Xcode.app/Contents/Developer");
    EncoderConfig config;
    config.codec = GetString(options, "codec", "h264") == "hevc" ? Codec::HEVC : Codec::H264;
    config.lowLatency = GetBool(options, "lowLatency", true);
    config.bitrate = (int)GetNumber(options, "bitrate", 8'000'000);
    config.expectedFrameRate = (int)GetNumber(options, "frameRate", 60);

    std::string error;
    source_.reset(SimulatorSource::Open(udid, developerDir, &error));
    if (!source_) {
      Napi::Error::New(env, error).ThrowAsJavaScriptException();
      return;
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

  ~SimulatorStream() override { Shutdown(); }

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
    return out;
  }

  Napi::Value Close(const Napi::CallbackInfo &info) {
    Shutdown();
    return info.Env().Undefined();
  }

  std::unique_ptr<SimulatorSource> source_;
  std::unique_ptr<VideoEncoder> encoder_;
  Napi::ThreadSafeFunction frameTsfn_;
  Napi::ThreadSafeFunction eventTsfn_;
  std::atomic<uint64_t> droppedQueue_{0};
  bool closed_ = false;
};

Napi::FunctionReference SimulatorStream::constructor;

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

  // touch(phase: 'down'|'move'|'up', points: {x, y}[])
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
    hid_->Touch(phase, std::move(points));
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

}  // namespace

Napi::Object Init(Napi::Env env, Napi::Object exports) {
  SimulatorStream::Init(env, exports);
  SimulatorInput::Init(env, exports);
  return exports;
}

NODE_API_MODULE(lobehub_mac_stream, Init)
