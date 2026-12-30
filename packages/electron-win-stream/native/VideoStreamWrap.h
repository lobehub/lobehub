#pragma once

#include <napi.h>

namespace lobe {

// new VideoStream({ kind: 'display', width, height, bitrate?, frameRate?, codec? }, onFrame, onEvent)
void RegisterVideoStream(Napi::Env env, Napi::Object exports);

}  // namespace lobe
