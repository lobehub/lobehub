#include <gtest/gtest.h>
#include <windows.h>

#include <nlohmann/json.hpp>
#include <string>
#include <vector>

#include "stream/DropProbe.h"

using nlohmann::json;
using namespace lobe::stream;

TEST(DropProbe, WritesAndReadsPointsAsDropHoverCarriesThem) {
  EXPECT_EQ(ProbePointLine(0.25, 1), "0.250000 1.000000\n");
  auto point = ParseProbePoint("0.250000 1.000000");
  ASSERT_TRUE(point);
  EXPECT_DOUBLE_EQ(point->first, 0.25);
  EXPECT_DOUBLE_EQ(point->second, 1);
  // A Windows line end is fine.
  EXPECT_TRUE(ParseProbePoint("0 0\r"));
}

TEST(DropProbe, TakesNoPointOutsideThePicture) {
  for (const char *line : {"", "0.5", "0.5 ", "x 0.5", "0.5 0.5 0.5", "-0.1 0.5", "0.5 1.01", "nan 0.5", "inf 0", "0.5,0.5"})
    EXPECT_FALSE(ParseProbePoint(line)) << line;
}

TEST(DropProbe, AnswersInTheDropTargetShape) {
  DropTarget window{true, std::string("Notepad"), PictureRect{0.25, 0.5, 0.5, 0.25}};
  EXPECT_EQ(json::parse(ProbeAnswerLine(window)), (json{{"type", "drop-target"},
                                                        {"droppable", true},
                                                        {"app", "Notepad"},
                                                        {"rect", {{"x", 0.25}, {"y", 0.5}, {"width", 0.5}, {"height", 0.25}}}}));
  // Over the desktop: no window, no app.
  EXPECT_EQ(DropTargetMessage(DropTarget{true, std::nullopt, std::nullopt}), (json{{"type", "drop-target"}, {"droppable", true}}));
  auto read = ParseProbeAnswer(ProbeAnswerLine(window));
  ASSERT_TRUE(read);
  EXPECT_TRUE(read->droppable);
  EXPECT_EQ(read->app, "Notepad");
  ASSERT_TRUE(read->rect);
  EXPECT_DOUBLE_EQ(read->rect->x, 0.25);
  EXPECT_DOUBLE_EQ(read->rect->height, 0.25);
}

TEST(DropProbe, CutsALongAppNameToWhatTheViewerTakes) {
  std::string name(300, 'a');
  auto read = ParseProbeAnswer(json{{"droppable", true}, {"app", name}}.dump());
  ASSERT_TRUE(read);
  EXPECT_EQ(read->app->size(), 256u);
  EXPECT_EQ(DropTargetMessage(DropTarget{true, name, std::nullopt})["app"].get<std::string>().size(), 256u);
}

TEST(DropProbe, TakesNoAnswerTheViewerWouldRefuse) {
  for (const char *line : {"", "{", "[]", "{}", R"({"droppable":"yes"})", R"({"droppable":true,"app":3})",
                           R"({"droppable":true,"rect":{"x":0,"y":0,"width":1}})",
                           R"({"droppable":true,"rect":{"x":0,"y":0,"width":1.5,"height":1}})"})
    EXPECT_FALSE(ParseProbeAnswer(line)) << line;
}

namespace {

// lobehub-remote-control.exe next to the tests, as the build leaves it.
std::wstring ProgramPath() {
  std::wstring self(32768, L'\0');
  self.resize(GetModuleFileNameW(nullptr, self.data(), static_cast<DWORD>(self.size())));
  return self.substr(0, self.find_last_of(L"\\/") + 1) + L"lobehub-remote-control.exe";
}

// Up to `count` lines of what `out` gives within 5 s.
std::vector<std::string> ReadLines(HANDLE out, size_t count) {
  std::string text;
  std::vector<std::string> lines;
  ULONGLONG deadline = GetTickCount64() + 5000;
  while (lines.size() < count && GetTickCount64() < deadline) {
    DWORD available = 0;
    if (!PeekNamedPipe(out, nullptr, 0, nullptr, &available, nullptr)) break;
    if (!available) {
      Sleep(10);
      continue;
    }
    std::string chunk(available, '\0');
    DWORD read = 0;
    ReadFile(out, chunk.data(), available, &read, nullptr);
    text.append(chunk.data(), read);
    size_t end;
    while ((end = text.find('\n')) != std::string::npos) {
      lines.push_back(text.substr(0, end));
      text.erase(0, end + 1);
    }
  }
  return lines;
}

}  // namespace

TEST(DropProbe, AnswersEveryLineUntilItsInputEnds) {
  std::wstring program = ProgramPath();
  if (GetFileAttributesW(program.c_str()) == INVALID_FILE_ATTRIBUTES) GTEST_SKIP() << "no program built next to the tests";
  SECURITY_ATTRIBUTES inherit{sizeof(inherit), nullptr, TRUE};
  HANDLE inRead, inWrite, outRead, outWrite;
  ASSERT_TRUE(CreatePipe(&inRead, &inWrite, &inherit, 0));
  ASSERT_TRUE(CreatePipe(&outRead, &outWrite, &inherit, 0));
  SetHandleInformation(inWrite, HANDLE_FLAG_INHERIT, 0);
  SetHandleInformation(outRead, HANDLE_FLAG_INHERIT, 0);
  STARTUPINFOW startup{};
  startup.cb = sizeof(startup);
  startup.dwFlags = STARTF_USESTDHANDLES;
  startup.hStdInput = inRead;
  startup.hStdOutput = outWrite;
  startup.hStdError = outWrite;
  std::wstring command = L"\"" + program + L"\" --drop-probe";
  PROCESS_INFORMATION process{};
  ASSERT_TRUE(CreateProcessW(program.c_str(), command.data(), nullptr, nullptr, TRUE, CREATE_NO_WINDOW, nullptr, nullptr, &startup, &process));
  CloseHandle(inRead);
  CloseHandle(outWrite);

  std::string points = ProbePointLine(0.5, 0.5) + "no point\n";
  DWORD written = 0;
  ASSERT_TRUE(WriteFile(inWrite, points.data(), static_cast<DWORD>(points.size()), &written, nullptr));
  auto lines = ReadLines(outRead, 2);
  ASSERT_EQ(lines.size(), 2u);
  // Whatever is under the middle of this screen (nothing, where the tests run without a desktop).
  auto middle = ParseProbeAnswer(lines[0]);
  ASSERT_TRUE(middle);
  EXPECT_TRUE(middle->droppable);
  // A line that is no point is answered too, as nowhere to drop.
  auto nowhere = ParseProbeAnswer(lines[1]);
  ASSERT_TRUE(nowhere);
  EXPECT_FALSE(nowhere->droppable);

  CloseHandle(inWrite);
  EXPECT_EQ(WaitForSingleObject(process.hProcess, 3000), WAIT_OBJECT_0);
  DWORD code = 1;
  GetExitCodeProcess(process.hProcess, &code);
  EXPECT_EQ(code, 0u);
  CloseHandle(outRead);
  CloseHandle(process.hThread);
  CloseHandle(process.hProcess);
}
