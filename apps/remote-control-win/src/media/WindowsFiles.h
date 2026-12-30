#pragma once

#include <windows.h>

#include <filesystem>
#include <optional>
#include <string>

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
