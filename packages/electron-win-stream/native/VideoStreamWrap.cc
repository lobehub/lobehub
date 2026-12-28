#include "VideoStreamWrap.h"

#include <algorithm>

#include <memory>
#include <stdexcept>
#include <string>

#include "DisplayStream.h"

namespace lobe {
namespace {

// Frames waiting for the JavaScript thread; beyond this a frame is dropped and counted.
constexpr size_t kMaxQueuedFrames = 16;

int IntOption(const Napi::Object &options, const char *key, int fallback) {
  Napi::Value value = options.Get(key);
  return value.IsNumber() ? value.As<Napi::Number>().Int32Value() : fallback;
}

Napi::Buffer<uint8_t> ToBuffer(Napi::Env env, const std::vector<uint8_t> &bytes) {
  return Napi::Buffer<uint8_t>::Copy(env, bytes.data(), bytes.size());
}

class VideoStreamWrap : public Napi::ObjectWrap<VideoStreamWrap> {
 public:
  static void Register(Napi::Env env, Napi::Object exports) {
    Napi::Function fn = DefineClass(env, "VideoStream",
                                    {
                                        InstanceMethod("close", &VideoStreamWrap::Close),
                                        InstanceMethod("requestKeyframe", &VideoStreamWrap::RequestKeyframe),
                                        InstanceMethod("setBitrate", &VideoStreamWrap::SetBitrate),
                                        InstanceMethod("stats", &VideoStreamWrap::Stats),
                                    });
    exports.Set("VideoStream", fn);
  }

  explicit VideoStreamWrap(const Napi::CallbackInfo &info) : Napi::ObjectWrap<VideoStreamWrap>(info) {
    Napi::Env env = info.Env();
    if (info.Length() < 2 || !info[0].IsObject() || !info[1].IsFunction()) {
      Napi::TypeError::New(env, "VideoStream(options, onFrame, onEvent?)").ThrowAsJavaScriptException();
      return;
    }
    Napi::Object options = info[0].As<Napi::Object>();
    Napi::Value kind = options.Get("kind");
    if (!kind.IsString() || kind.As<Napi::String>().Utf8Value() != "display") {
      Napi::Error::New(env, "Only the display can be streamed on Windows").ThrowAsJavaScriptException();
      return;
    }
    Napi::Value codec = options.Get("codec");
    if (codec.IsString() && codec.As<Napi::String>().Utf8Value() != "h264") {
      Napi::Error::New(env, "Windows streams H.264 only").ThrowAsJavaScriptException();
      return;
    }
    DisplayStreamOptions streamOptions;
    // Even sizes, as NV12 and the encoders need.
    streamOptions.width = IntOption(options, "width", 0) & ~1;
    streamOptions.height = IntOption(options, "height", 0) & ~1;
    // A sample duration divides by it: at least one frame a second.
    streamOptions.frameRate = std::max(1, IntOption(options, "frameRate", 60));
    streamOptions.bitrate = static_cast<uint32_t>(IntOption(options, "bitrate", 8'000'000));
    if (streamOptions.width < 16 || streamOptions.height < 16) {
      Napi::RangeError::New(env, "width and height are required").ThrowAsJavaScriptException();
      return;
    }

    frames_ = Napi::ThreadSafeFunction::New(env, info[1].As<Napi::Function>(), "lobehub-win-video", kMaxQueuedFrames, 1);
    if (info.Length() > 2 && info[2].IsFunction()) {
      events_ = Napi::ThreadSafeFunction::New(env, info[2].As<Napi::Function>(), "lobehub-win-video-event", 0, 1);
      hasEvents_ = true;
    }
    try {
      stream_ = std::make_unique<DisplayStream>(
          streamOptions, [this](VideoFrameOut &&frame) { return DeliverFrame(std::move(frame)); },
          [this](std::string &&event) { DeliverEvent(std::move(event)); });
    } catch (const std::exception &error) {
      ReleaseCallbacks();
      Napi::Error::New(env, std::string("Screen capture could not start: ") + error.what()).ThrowAsJavaScriptException();
    }
  }

  ~VideoStreamWrap() override {
    if (stream_) stream_->Close();
    ReleaseCallbacks();
  }

 private:
  bool DeliverFrame(VideoFrameOut &&frame) {
    auto *data = new VideoFrameOut(std::move(frame));
    napi_status status = frames_.NonBlockingCall(data, [](Napi::Env env, Napi::Function callback, VideoFrameOut *out) {
      std::unique_ptr<VideoFrameOut> owned(out);
      if (!env || !callback) return;
      Napi::Object frame = Napi::Object::New(env);
      frame.Set("data", ToBuffer(env, owned->unit.data));
      frame.Set("key", owned->unit.key);
      frame.Set("captureUs", owned->captureUs);
      frame.Set("encodedUs", owned->encodedUs);
      frame.Set("width", owned->width);
      frame.Set("height", owned->height);
      if (!owned->unit.paramSets.empty()) {
        Napi::Array sets = Napi::Array::New(env, owned->unit.paramSets.size());
        for (size_t i = 0; i < owned->unit.paramSets.size(); i++) sets.Set(i, ToBuffer(env, owned->unit.paramSets[i]));
        frame.Set("paramSets", sets);
      }
      callback.Call({frame});
    });
    if (status != napi_ok) delete data;
    return status == napi_ok;
  }

  void DeliverEvent(std::string &&event) {
    if (!hasEvents_) return;
    auto *data = new std::string(std::move(event));
    napi_status status = events_.NonBlockingCall(data, [](Napi::Env env, Napi::Function callback, std::string *json) {
      std::unique_ptr<std::string> owned(json);
      if (env && callback) callback.Call({Napi::String::New(env, *owned)});
    });
    if (status != napi_ok) delete data;
  }

  void ReleaseCallbacks() {
    if (released_) return;
    released_ = true;
    if (frames_) frames_.Release();
    if (hasEvents_) events_.Release();
  }

  Napi::Value Close(const Napi::CallbackInfo &info) {
    if (stream_) stream_->Close();
    ReleaseCallbacks();
    return info.Env().Undefined();
  }

  Napi::Value RequestKeyframe(const Napi::CallbackInfo &info) {
    if (stream_) stream_->RequestKeyframe();
    return info.Env().Undefined();
  }

  Napi::Value SetBitrate(const Napi::CallbackInfo &info) {
    if (stream_ && info.Length() > 0 && info[0].IsNumber()) {
      stream_->SetBitrate(info[0].As<Napi::Number>().Uint32Value());
    }
    return info.Env().Undefined();
  }

  Napi::Value Stats(const Napi::CallbackInfo &info) {
    Napi::Object out = Napi::Object::New(info.Env());
    DisplayStreamStats stats = stream_ ? stream_->Stats() : DisplayStreamStats{};
    out.Set("encoderDropped", static_cast<double>(stats.encoderDropped));
    out.Set("queueDropped", static_cast<double>(stats.queueDropped));
    out.Set("encoder", stats.encoder);
    out.Set("hardwareEncoder", stats.hardware);
    return out;
  }

  std::unique_ptr<DisplayStream> stream_;
  Napi::ThreadSafeFunction frames_;
  Napi::ThreadSafeFunction events_;
  bool hasEvents_ = false;
  bool released_ = false;
};

}  // namespace

void RegisterVideoStream(Napi::Env env, Napi::Object exports) { VideoStreamWrap::Register(env, exports); }

}  // namespace lobe
