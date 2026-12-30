// Dropped files on this PC itself: saving into a folder and the data object a drop carries. Runs in
// the session the tests run in (over ssh, session 0): nothing here touches the person's desktop.
#include <gtest/gtest.h>
#include <windows.h>
#include <sddl.h>
#include <shellapi.h>
#include <shlobj.h>

#include <filesystem>
#include <fstream>
#include <sstream>
#include <string>
#include <vector>

#include "media/DropTool.h"
#include "media/WindowsFiles.h"

using namespace lobe;
namespace fs = std::filesystem;

namespace {

struct TempFolder {
  fs::path path = fs::temp_directory_path() / (L"lobe-rc-files-" + std::to_wstring(GetCurrentProcessId()) + L"-" +
                                               std::to_wstring(GetTickCount64()));
  TempFolder() { fs::create_directories(path); }
  ~TempFolder() {
    std::error_code ignored;
    fs::remove_all(path, ignored);
  }
  std::vector<fs::path> Entries() const {
    std::vector<fs::path> out;
    for (const auto &entry : fs::directory_iterator(path)) out.push_back(entry.path());
    return out;
  }
};

std::string Contents(const fs::path &path) {
  std::ifstream in(path, std::ios::binary);
  std::stringstream out;
  out << in.rdbuf();
  return out.str();
}

bool Hidden(const fs::path &path) { return (GetFileAttributesW(path.c_str()) & FILE_ATTRIBUTE_HIDDEN) != 0; }

}  // namespace

TEST(WindowsFiles, WritesHiddenUntilKeptAndNeverReplaces) {
  TempFolder folder;
  media::WindowsFiles files(folder.path);
  stream::FileError error;
  auto partial = files.CreatePartial(error);
  ASSERT_TRUE(partial) << error.message;
  auto entries = folder.Entries();
  ASSERT_EQ(entries.size(), 1u);
  EXPECT_TRUE(Hidden(entries[0]));
  EXPECT_EQ(entries[0].extension(), L".part");
  const uint8_t bytes[] = {'h', 'i'};
  ASSERT_TRUE(partial->Write(bytes, 2, error));

  std::ofstream(folder.path / L"taken.txt") << "older";
  std::string path;
  bool taken = false;
  EXPECT_FALSE(partial->Keep("taken.txt", path, taken, error));
  EXPECT_TRUE(taken);
  EXPECT_EQ(Contents(folder.path / L"taken.txt"), "older");
  // A name of any script, as the viewer's file had it.
  ASSERT_TRUE(partial->Keep("\xe6\x8a\xa5\xe5\x91\x8a.txt", path, taken, error)) << error.message;
  fs::path kept = folder.path / L"\u62a5\u544a.txt";
  EXPECT_EQ(fs::path(std::u8string(path.begin(), path.end())), kept);
  partial.reset();
  EXPECT_EQ(Contents(kept), "hi");
  EXPECT_FALSE(Hidden(kept));
  EXPECT_EQ(folder.Entries().size(), 2u);
}

TEST(WindowsFiles, RemovesAPartialFileThatIsNotKept) {
  TempFolder folder;
  media::WindowsFiles files(folder.path);
  stream::FileError error;
  auto partial = files.CreatePartial(error);
  ASSERT_TRUE(partial);
  const uint8_t bytes[] = {'x'};
  ASSERT_TRUE(partial->Write(bytes, 1, error));
  partial.reset();
  EXPECT_TRUE(folder.Entries().empty());
}

TEST(WindowsFiles, SaysAFolderItCannotWriteIsDenied) {
  TempFolder parent;
  // Everyone may read it and nobody may write, administrators included.
  PSECURITY_DESCRIPTOR descriptor = nullptr;
  ASSERT_TRUE(ConvertStringSecurityDescriptorToSecurityDescriptorW(L"D:P(A;;GR;;;WD)", SDDL_REVISION_1, &descriptor, nullptr));
  SECURITY_ATTRIBUTES attributes{sizeof(attributes), descriptor, FALSE};
  fs::path locked = parent.path / L"locked";
  ASSERT_TRUE(CreateDirectoryW(locked.c_str(), &attributes));
  LocalFree(descriptor);
  media::WindowsFiles files(locked);
  stream::FileError error;
  EXPECT_FALSE(files.CreatePartial(error));
  EXPECT_TRUE(error.denied);
  EXPECT_FALSE(error.message.empty());
  RemoveDirectoryW(locked.c_str());
}

TEST(WindowsFiles, MapsPointsAndWindowsOnTheDisplay) {
  RECT display{-1920, 0, 0, 1080};
  POINT origin = media::PointOnDisplay(display, 0, 0);
  EXPECT_EQ(origin.x, -1920);
  EXPECT_EQ(origin.y, 0);
  // The far edge belongs to whatever is next to the display.
  POINT edge = media::PointOnDisplay(display, 1, 1);
  EXPECT_EQ(edge.x, -1);
  EXPECT_EQ(edge.y, 1079);
  POINT middle = media::PointOnDisplay(display, 0.5, 0.5);
  EXPECT_EQ(middle.x, -960);
  EXPECT_EQ(middle.y, 540);

  RECT window{-1920 + 480, 270, -1920 + 2400, 540};
  auto rect = media::RectOnDisplay(display, window);
  EXPECT_DOUBLE_EQ(rect.x, 0.25);
  EXPECT_DOUBLE_EQ(rect.y, 0.25);
  // Clipped to the display.
  EXPECT_DOUBLE_EQ(rect.width, 0.75);
  EXPECT_DOUBLE_EQ(rect.height, 0.25);
}

TEST(WindowsFiles, ReadsTheDropToolsAnswer) {
  EXPECT_EQ(media::ParseDropAnswer("{\"dropped\":true}\n"), true);
  EXPECT_EQ(media::ParseDropAnswer("noise\r\n{\"dropped\":false}\r\n"), false);
  EXPECT_EQ(media::ParseDropAnswer(""), std::nullopt);
  EXPECT_EQ(media::ParseDropAnswer("{\"dropped\":"), std::nullopt);
  EXPECT_EQ(media::ParseDropAnswer("{\"dropped\":1}"), std::nullopt);
}

TEST(DropTool, CarriesTheFilesAsExplorersOwnDragDoes) {
  TempFolder folder;
  std::vector<std::wstring> paths = {(folder.path / L"a.txt").wstring(), (folder.path / L"\u62a5\u544a.pdf").wstring()};
  for (const auto &path : paths) std::ofstream(fs::path(path)) << "x";
  ASSERT_TRUE(SUCCEEDED(OleInitialize(nullptr)));
  {
    std::string error;
    auto data = media::FilesDataObject(paths, error);
    ASSERT_TRUE(data) << error;
    FORMATETC format{CF_HDROP, nullptr, DVASPECT_CONTENT, -1, TYMED_HGLOBAL};
    STGMEDIUM medium{};
    ASSERT_EQ(data->GetData(&format, &medium), S_OK);
    auto drop = static_cast<HDROP>(GlobalLock(medium.hGlobal));
    ASSERT_EQ(DragQueryFileW(drop, 0xFFFFFFFF, nullptr, 0), 2u);
    std::vector<std::wstring> carried;
    for (UINT i = 0; i < 2; i++) {
      wchar_t name[MAX_PATH] = {};
      DragQueryFileW(drop, i, name, MAX_PATH);
      carried.push_back(name);
    }
    GlobalUnlock(medium.hGlobal);
    ReleaseStgMedium(&medium);
    EXPECT_EQ(carried, paths);
    // The shell's own list, which Explorer reads first.
    FORMATETC idList{static_cast<CLIPFORMAT>(RegisterClipboardFormatW(CFSTR_SHELLIDLIST)), nullptr, DVASPECT_CONTENT, -1, TYMED_HGLOBAL};
    EXPECT_EQ(data->QueryGetData(&idList), S_OK);

    // Files from two folders, or none at all, are no drop.
    EXPECT_FALSE(media::FilesDataObject({paths[0], L"C:\\Windows\\win.ini"}, error));
    EXPECT_FALSE(media::FilesDataObject({}, error));
    EXPECT_FALSE(media::FilesDataObject({(folder.path / L"missing.txt").wstring()}, error));
  }
  OleUninitialize();
}

TEST(DropTool, FallsBackToAPlainFileListTheShellCanStillRead) {
  TempFolder folder;
  fs::create_directories(folder.path / L"Photos");
  std::vector<std::wstring> paths = {(folder.path / L"a b.txt").wstring(), (folder.path / L"Photos").wstring()};
  std::ofstream(fs::path(paths[0])) << "x";
  ASSERT_TRUE(SUCCEEDED(OleInitialize(nullptr)));
  {
    std::string error;
    auto data = media::HDropDataObject(paths, error);
    ASSERT_TRUE(data) << error;
    FORMATETC format{CF_HDROP, nullptr, DVASPECT_CONTENT, -1, TYMED_HGLOBAL};
    STGMEDIUM medium{};
    ASSERT_EQ(data->GetData(&format, &medium), S_OK);
    auto drop = static_cast<HDROP>(GlobalLock(medium.hGlobal));
    ASSERT_EQ(DragQueryFileW(drop, 0xFFFFFFFF, nullptr, 0), 2u);
    std::vector<std::wstring> carried;
    for (UINT i = 0; i < 2; i++) {
      wchar_t name[MAX_PATH] = {};
      DragQueryFileW(drop, i, name, MAX_PATH);
      carried.push_back(name);
    }
    GlobalUnlock(medium.hGlobal);
    ReleaseStgMedium(&medium);
    EXPECT_EQ(carried, paths);
    // A file that is not there, or nothing, is still no drop.
    EXPECT_FALSE(media::HDropDataObject({(folder.path / L"missing.txt").wstring()}, error));
    EXPECT_FALSE(media::HDropDataObject({}, error));
  }
  OleUninitialize();
}
