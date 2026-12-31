#pragma once

#include <windows.h>

#include <filesystem>
#include <optional>
#include <string>
#include <vector>

#include "common/SerialQueue.h"
#include "stream/FileReceiver.h"

namespace lobe::media {

// The pixel at x, y (0..1) of `display`. The far edge minus one pixel, as for input: the edge
// itself belongs to whatever is next to it.
POINT PointOnDisplay(const RECT &display, double x, double y);
// The part of `window` on `display`, as 0..1 of it.
stream::PictureRect RectOnDisplay(const RECT &display, const RECT &window);
// The drop tool's answer on its last line ({"dropped": bool}); nothing when it gave none.
std::optional<bool> ParseDropAnswer(const std::string &output);
// Runs the drop tool (DropTool.h) as `token`'s user, in the session of the token, and returns what
// it printed up to its answer. A tool that gives none in 10 s is ended; one that answered may stay a
// while for a slow drop target. `point` is in physical pixels of that session's screen.
std::string LaunchDropTool(HANDLE token, POINT point, const std::vector<std::string> &paths);
// Starts `command` as `token`'s user, on their desktop, handing it only the pipes given (both or
// none): none of the publisher's own handles reach a process that runs as them.
bool StartAsUser(HANDLE token, const std::wstring &program, std::wstring command, HANDLE input, HANDLE output,
                 PROCESS_INFORMATION &process);
// What files let go at x, y (0..1 of this session's primary display) would land in: the window on
// top there, or the desktop. As the publisher answers drop-hover, and the drop probe in a Remote
// Desktop session (WindowsDropProbe.h) does for its own screen.
stream::DropTarget DropTargetOnScreen(double x, double y);

// Dropped files on this PC. They are saved to the Downloads folder of the person signed in at the
// console, written as that person rather than as SYSTEM: the files are theirs (owner, inherited
// permissions) as if they had downloaded them, and a junction they planted in their own folder
// cannot steer a SYSTEM write anywhere. Drops into apps and "show in folder" run as that person too
// (DropTool.h). With `folder` set, files go there as this process instead (tests).
class WindowsFiles : public stream::FileHost {
 public:
  explicit WindowsFiles(std::optional<std::filesystem::path> folder = std::nullopt);
  ~WindowsFiles() override;

  std::unique_ptr<stream::PartialFile> CreatePartial(stream::FileError &error) override;
  stream::DropTarget TargetAt(double x, double y) override;
  void Place(std::vector<std::string> paths, double x, double y, std::function<void(stream::DropOutcome)> done) override;
  void Reveal(const std::string &path) override;

 private:
  std::optional<std::filesystem::path> folder_;
  // One drop at a time: each moves the pointer.
  SerialQueue drops_;
};

}  // namespace lobe::media
