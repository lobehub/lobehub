#include <napi.h>

#ifdef _WIN32
#include <windows.h>
#include <timeapi.h>

#include <memory>
#include <string>

#include "Display.h"
#include "DisplayInput.h"
#include "VideoStreamWrap.h"
#endif

namespace {

#ifdef _WIN32
bool timerRaised = false;
#endif

// Asks Windows for a 1 ms system timer for this process (process-scoped since Windows 10 2004). The
// default 15.6 ms tick starves libdatachannel's video pacer, which is sized for a 2 ms interval, and
// streaming falls seconds behind. Held until the process exits; a second call does nothing.
Napi::Value RaiseTimerResolution(const Napi::CallbackInfo &info) {
#ifdef _WIN32
  if (!timerRaised) timerRaised = timeBeginPeriod(1) == TIMERR_NOERROR;
  return Napi::Boolean::New(info.Env(), timerRaised);
#else
  return Napi::Boolean::New(info.Env(), false);
#endif
}

#ifdef _WIN32

double Arg(const Napi::CallbackInfo &info, size_t index) {
  return info.Length() > index && info[index].IsNumber() ? info[index].As<Napi::Number>().DoubleValue()
                                                         : 0.0;
}

bool IsDown(const Napi::Value &phase) {
  return phase.IsString() && phase.As<Napi::String>().Utf8Value() == "down";
}

bool ParseButton(const Napi::Value &value, lobe::MouseButton &button) {
  if (!value.IsString()) return false;
  std::string name = value.As<Napi::String>().Utf8Value();
  if (name == "left") button = lobe::MouseButton::Left;
  else if (name == "right") button = lobe::MouseButton::Right;
  else if (name == "middle") button = lobe::MouseButton::Middle;
  else return false;
  return true;
}

class DisplayInputWrap : public Napi::ObjectWrap<DisplayInputWrap> {
 public:
  static void Register(Napi::Env env, Napi::Object exports) {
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

  explicit DisplayInputWrap(const Napi::CallbackInfo &info) : Napi::ObjectWrap<DisplayInputWrap>(info) {}

 private:
  // move(x, y)
  Napi::Value Move(const Napi::CallbackInfo &info) {
    input_.Move(Arg(info, 0), Arg(info, 1));
    return info.Env().Undefined();
  }

  // button('left'|'right'|'middle', 'down'|'up', x, y)
  Napi::Value Button(const Napi::CallbackInfo &info) {
    lobe::MouseButton button;
    if (info.Length() < 2 || !ParseButton(info[0], button)) return info.Env().Undefined();
    input_.Button(button, IsDown(info[1]), Arg(info, 2), Arg(info, 3));
    return info.Env().Undefined();
  }

  // wheel(dx, dy, x, y)
  Napi::Value Wheel(const Napi::CallbackInfo &info) {
    input_.Wheel(Arg(info, 0), Arg(info, 1), Arg(info, 2), Arg(info, 3));
    return info.Env().Undefined();
  }

  // key(scanCode, 'down'|'up')
  Napi::Value Key(const Napi::CallbackInfo &info) {
    if (info.Length() < 2 || !info[0].IsNumber()) return info.Env().Undefined();
    input_.Key(info[0].As<Napi::Number>().Uint32Value(), IsDown(info[1]));
    return info.Env().Undefined();
  }

  Napi::Value Close(const Napi::CallbackInfo &info) {
    input_.Close();
    return info.Env().Undefined();
  }

  lobe::DisplayInput input_;
};

Napi::Value MainDisplay(const Napi::CallbackInfo &info) {
  lobe::MainDisplayInfo display = lobe::MainDisplay();
  Napi::Object result = Napi::Object::New(info.Env());
  result.Set("x", display.x);
  result.Set("y", display.y);
  result.Set("width", display.width);
  result.Set("height", display.height);
  result.Set("pixelWidth", display.pixelWidth);
  result.Set("pixelHeight", display.pixelHeight);
  return result;
}

Napi::Value ScreenLocked(const Napi::CallbackInfo &info) {
  return Napi::Boolean::New(info.Env(), lobe::ScreenLocked());
}

Napi::Value DeclareUserActivity(const Napi::CallbackInfo &info) {
  return Napi::Boolean::New(info.Env(), lobe::DeclareUserActivity());
}

#endif

Napi::Object Init(Napi::Env env, Napi::Object exports) {
  exports.Set("raiseTimerResolution", Napi::Function::New(env, RaiseTimerResolution));
#ifdef _WIN32
  DisplayInputWrap::Register(env, exports);
  lobe::RegisterVideoStream(env, exports);
  exports.Set("mainDisplay", Napi::Function::New(env, MainDisplay));
  exports.Set("screenLocked", Napi::Function::New(env, ScreenLocked));
  exports.Set("declareUserActivity", Napi::Function::New(env, DeclareUserActivity));
#endif
  return exports;
}

}  // namespace

NODE_API_MODULE(lobehub_win_stream, Init)
