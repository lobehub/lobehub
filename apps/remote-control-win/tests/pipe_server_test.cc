#include <gtest/gtest.h>

#include <windows.h>

#include <atomic>
#include <chrono>
#include <condition_variable>
#include <mutex>
#include <string>
#include <vector>

#include "helper/PipeServer.h"

namespace {

std::wstring UniqueName() {
  static std::atomic<int> next{0};
  return L"\\\\.\\pipe\\lobehub-rc-test-" + std::to_wstring(GetCurrentProcessId()) + L"-" + std::to_wstring(next++);
}

struct Recorder {
  std::mutex mutex;
  std::condition_variable changed;
  std::vector<std::string> lines;
  int connects = 0;
  int disconnects = 0;

  lobe::helper::PipeServer::Callbacks Callbacks() {
    return {
        [this] { Bump([&] { connects++; }); },
        [this](std::string line) { Bump([&] { lines.push_back(std::move(line)); }); },
        [this] { Bump([&] { disconnects++; }); },
    };
  }
  template <typename F> void Bump(F f) {
    std::lock_guard<std::mutex> lock(mutex);
    f();
    changed.notify_all();
  }
  template <typename P> bool WaitFor(P predicate) {
    std::unique_lock<std::mutex> lock(mutex);
    return changed.wait_for(lock, std::chrono::seconds(5), predicate);
  }
};

HANDLE Connect(const std::wstring &name) {
  WaitNamedPipeW(name.c_str(), 2000);
  return CreateFileW(name.c_str(), GENERIC_READ | GENERIC_WRITE, 0, nullptr, OPEN_EXISTING, 0, nullptr);
}

void Write(HANDLE pipe, const std::string &text) {
  DWORD written = 0;
  ASSERT_TRUE(WriteFile(pipe, text.data(), static_cast<DWORD>(text.size()), &written, nullptr));
}

std::string ReadSome(HANDLE pipe) {
  char buffer[256];
  DWORD read = 0;
  if (!ReadFile(pipe, buffer, sizeof(buffer), &read, nullptr)) return {};
  return std::string(buffer, read);
}

}  // namespace

TEST(PipeServer, ExchangesLinesWithTheAllowedUser) {
  Recorder recorder;
  lobe::helper::PipeServer server;
  std::wstring name = UniqueName();
  std::string error;
  ASSERT_TRUE(server.Start(name, lobe::helper::CurrentUserSid(), recorder.Callbacks(), error)) << error;
  HANDLE client = Connect(name);
  ASSERT_NE(client, INVALID_HANDLE_VALUE) << GetLastError();
  Write(client, "hello\n{\"a\":1}\n\npartial");
  ASSERT_TRUE(recorder.WaitFor([&] { return recorder.lines.size() == 2; }));
  EXPECT_EQ(recorder.lines[0], "hello");
  EXPECT_EQ(recorder.lines[1], "{\"a\":1}");
  EXPECT_EQ(recorder.connects, 1);
  ASSERT_TRUE(server.Send("pong"));
  EXPECT_EQ(ReadSome(client), "pong\n");
  CloseHandle(client);
  ASSERT_TRUE(recorder.WaitFor([&] { return recorder.disconnects == 1; }));
  EXPECT_FALSE(server.Send("nobody"));
  server.Stop();
}

TEST(PipeServer, CutsOffAnOverlongLineAndTakesTheNextClient) {
  Recorder recorder;
  lobe::helper::PipeServer server;
  std::wstring name = UniqueName();
  std::string error;
  ASSERT_TRUE(server.Start(name, lobe::helper::CurrentUserSid(), recorder.Callbacks(), error, 16)) << error;
  HANDLE first = Connect(name);
  ASSERT_NE(first, INVALID_HANDLE_VALUE);
  Write(first, std::string(40, 'x'));
  ASSERT_TRUE(recorder.WaitFor([&] { return recorder.disconnects == 1; }));
  EXPECT_TRUE(recorder.lines.empty());
  EXPECT_EQ(ReadSome(first), "");
  CloseHandle(first);
  HANDLE second = Connect(name);
  ASSERT_NE(second, INVALID_HANDLE_VALUE) << GetLastError();
  Write(second, "ok\n");
  ASSERT_TRUE(recorder.WaitFor([&] { return recorder.lines.size() == 1; }));
  EXPECT_EQ(recorder.lines[0], "ok");
  CloseHandle(second);
  server.Stop();
}

TEST(PipeServer, RefusesAUserItWasNotOpenedFor) {
  Recorder recorder;
  lobe::helper::PipeServer server;
  std::wstring name = UniqueName();
  std::string error;
  // BUILTIN\Guests: not this user.
  ASSERT_TRUE(server.Start(name, L"S-1-5-32-546", recorder.Callbacks(), error)) << error;
  HANDLE client = Connect(name);
  EXPECT_EQ(client, INVALID_HANDLE_VALUE);
  EXPECT_EQ(GetLastError(), static_cast<DWORD>(ERROR_ACCESS_DENIED));
  server.Stop();
}

TEST(PipeServer, RefusesToShareItsNameWithAnotherServer) {
  Recorder recorder;
  lobe::helper::PipeServer first;
  lobe::helper::PipeServer second;
  std::wstring name = UniqueName();
  std::string error;
  ASSERT_TRUE(first.Start(name, lobe::helper::CurrentUserSid(), recorder.Callbacks(), error)) << error;
  EXPECT_FALSE(second.Start(name, lobe::helper::CurrentUserSid(), recorder.Callbacks(), error));
  EXPECT_FALSE(error.empty());
  first.Stop();
}

TEST(PipeServer, StopsWhileAClientIsConnected) {
  Recorder recorder;
  lobe::helper::PipeServer server;
  std::wstring name = UniqueName();
  std::string error;
  ASSERT_TRUE(server.Start(name, lobe::helper::CurrentUserSid(), recorder.Callbacks(), error)) << error;
  HANDLE client = Connect(name);
  ASSERT_NE(client, INVALID_HANDLE_VALUE);
  ASSERT_TRUE(recorder.WaitFor([&] { return recorder.connects == 1; }));
  server.Stop();
  EXPECT_EQ(ReadSome(client), "");
  CloseHandle(client);
}
