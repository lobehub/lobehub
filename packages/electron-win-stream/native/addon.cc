#include <napi.h>

#ifdef _WIN32
#include <windows.h>
#include <timeapi.h>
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

Napi::Object Init(Napi::Env env, Napi::Object exports) {
  exports.Set("raiseTimerResolution", Napi::Function::New(env, RaiseTimerResolution));
  return exports;
}

}  // namespace

NODE_API_MODULE(lobehub_win_stream, Init)
