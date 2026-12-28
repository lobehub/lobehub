#pragma once

#include <windows.h>

#include <cstdarg>
#include <cstdio>
#include <mutex>

#include "Clock.h"

namespace lobe {

// Appends a line to the file named by LOBEHUB_WIN_STREAM_TRACE, when set: thread, time, message.
inline void Trace(const char *format, ...) {
  static FILE *file = [] {
    char path[MAX_PATH] = {};
    if (!GetEnvironmentVariableA("LOBEHUB_WIN_STREAM_TRACE", path, MAX_PATH)) return static_cast<FILE *>(nullptr);
    FILE *opened = nullptr;
    fopen_s(&opened, path, "a");
    return opened;
  }();
  if (!file) return;
  static std::mutex mutex;
  char message[512];
  va_list args;
  va_start(args, format);
  vsnprintf(message, sizeof(message), format, args);
  va_end(args);
  std::lock_guard<std::mutex> lock(mutex);
  fprintf(file, "%lu %.3f %s\n", GetCurrentThreadId(), NowUs() / 1000.0, message);
  fflush(file);
}

}  // namespace lobe
