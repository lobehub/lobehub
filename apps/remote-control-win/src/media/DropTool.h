#pragma once

#include <windows.h>
#include <objidl.h>
#include <wrl/client.h>

#include <string>
#include <vector>

namespace lobe::media {

// The files as Explorer's own drag carries them (the shell's ID list, CF_HDROP and the rest), for
// files of one folder; null with `error` set otherwise.
Microsoft::WRL::ComPtr<IDataObject> FilesDataObject(const std::vector<std::wstring> &paths, std::string &error);
// The files as a plain CF_HDROP, for paths the shell cannot give an ID list for (a \\tsclient drive
// it has not seen yet): Explorer, the desktop and apps that take files all read it.
Microsoft::WRL::ComPtr<IDataObject> HDropDataObject(const std::vector<std::wstring> &paths, std::string &error);

// lobehub-remote-control.exe --drop <x> <y>, which the publisher starts as the person signed in at
// the console with the files' paths on stdin, one per line (UTF-8), and x, y in physical pixels of
// the screen. Drops the files into whatever is under the point as a person dragging them there
// would. Prints one JSON line {"dropped": bool} and exits 0 when something took them, 1 when nothing
// did, 2 on bad arguments and 3 when the drag could not start.
int RunDropTool(const std::vector<std::wstring> &args);

}  // namespace lobe::media
