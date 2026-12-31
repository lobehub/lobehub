#pragma once

#include <cstdint>
#include <string>
#include <vector>

namespace lobe::media {

// One file or folder a drag out of the Remote Desktop session carries.
struct CaughtFile {
  std::string name;
  uint64_t size = 0;
  bool folder = false;
};

// The tool's two answer lines: the files the drag carried ({"files":[...]}, empty when no file drag
// came), then whether they were copied to the viewer ({"copied":true} or {"copied":false,"error":..}).
std::string CaughtLine(const std::vector<CaughtFile> &files);
std::string CopiedLine(bool copied, const std::string &error);
// A file name Windows' drag carried, safe to make a path of on the Mac: no separators, not . or ..
bool IsCaughtName(const std::string &name);

// lobehub-remote-control.exe --drag-catch <x> <y> <into>, which the publisher starts as the person
// signed in to the Remote Desktop session when the viewer's pointer left the picture with the button
// held. At x, y (physical pixels, the screen's edge where the pointer left) it puts a tiny invisible
// window that takes part in drag and drop, nudges the pointer over it, and when a file drag arrives,
// reads its files, cancels the drag on Windows (Esc: the viewer's own drag takes over on the Mac) and
// copies them into <into>, the viewer's folder (\\tsclient\LobeHub\...). Exits 0 after copying, 1
// when no file drag came, 2 on bad arguments.
int RunDragCatch(const std::vector<std::wstring> &args);

}  // namespace lobe::media
