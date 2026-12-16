#include <napi.h>

#import <Foundation/Foundation.h>

#include <memory>
#include <string>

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

Napi::Buffer<uint8_t> MoveToBuffer(Napi::Env env, std::vector<uint8_t> &&bytes) {
  auto *owned = new std::vector<uint8_t>(std::move(bytes));
  return Napi::Buffer<uint8_t>::New(env, owned->data(), owned->size(),
                                    [](Napi::Env, uint8_t *, std::vector<uint8_t> *data) { delete data; }, owned);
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
      out.Set("data", MoveToBuffer(env, std::move(owned->data)));
      out.Set("key", owned->key);
      out.Set("captureUs", owned->captureUs);
      out.Set("encodedUs", owned->encodedUs);
      out.Set("width", owned->width);
      out.Set("height", owned->height);
      if (!owned->paramSets.empty()) {
        Napi::Array sets = Napi::Array::New(env, owned->paramSets.size());
        for (size_t i = 0; i < owned->paramSets.size(); i++) sets.Set(i, MoveToBuffer(env, std::move(owned->paramSets[i])));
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

  void DeliverEvent(NSDictionary *event) {
    NSData *json = [NSJSONSerialization dataWithJSONObject:event options:0 error:nil];
    if (!json) return;
    auto *text = new std::string((const char *)json.bytes, json.length);
    napi_status status = eventTsfn_.NonBlockingCall(text, [](Napi::Env env, Napi::Function callback, std::string *data) {
      std::unique_ptr<std::string> owned(data);
      if (env && callback) callback.Call({Napi::String::New(env, *owned)});
    });
    if (status != napi_ok) delete text;
  }

  void Shutdown() {
    if (closed_) return;
    closed_ = true;
    if (source_) source_->Stop();      // no more Encode() calls after this
    if (encoder_) encoder_->Close();   // flushes; no more DeliverFrame() after this
    if (frameTsfn_) frameTsfn_.Release();
    if (eventTsfn_) eventTsfn_.Release();
  }

  Napi::Value RequestKeyframe(const Napi::CallbackInfo &info) {
    if (encoder_ && !closed_) encoder_->RequestKeyframe();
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

}  // namespace

Napi::Object Init(Napi::Env env, Napi::Object exports) {
  SimulatorStream::Init(env, exports);
  return exports;
}

NODE_API_MODULE(lobehub_mac_stream, Init)
