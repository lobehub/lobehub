#pragma once

#include <windows.h>

#include <cstdint>
#include <optional>
#include <string>

#include "stream/FileReceiver.h"

namespace lobe::media {

// lobehub-remote-control.exe --drop-probe, which the publisher starts as the person signed in to a
// Remote Desktop session while files are dragged over its picture: the publisher's own session
// cannot see that session's windows. Reads points on stdin and answers each on stdout, one line each
// (stream/DropProbe.h), as the publisher answers drop-hover for its own screen. Ends at the end of
// its input, or once no point came for 10 s.
int RunDropProbe();

// The probe for one drag, started in a session on the first point asked and kept until Close, a point
// in another session, or its own idle end (it is started again then). The calls come from one thread.
class DropProbe {
 public:
  DropProbe() = default;
  DropProbe(const DropProbe &) = delete;
  DropProbe &operator=(const DropProbe &) = delete;
  ~DropProbe();

  // What files let go at x, y (0..1 of `session`'s screen) would land in; nothing when the probe
  // could not be started or did not answer in time.
  std::optional<stream::DropTarget> Ask(uint32_t session, double x, double y);
  void Close();

 private:
  enum class Read { Line, Gone, Late };
  bool Start(uint32_t session);
  Read ReadLine(DWORD waitMs, std::string &line);

  std::optional<uint32_t> session_;
  HANDLE process_ = nullptr;
  HANDLE input_ = nullptr;
  HANDLE output_ = nullptr;
  std::string pending_;
};

}  // namespace lobe::media
