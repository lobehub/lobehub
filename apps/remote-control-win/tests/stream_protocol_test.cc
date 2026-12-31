#include <gtest/gtest.h>

#include <nlohmann/json.hpp>
#include <string>
#include <vector>

#include "stream/StreamProtocol.h"

using namespace lobe::stream;

TEST(StreamProtocol, ParsesTheViewersHello) {
  auto message = ParseControl(R"({"type":"hello","protocol":1,"viewerName":"InneisMac-Studio",
      "decoders":{"h264":true,"hevc":true},"unattendedCredential":"cred","viewport":{"width":3024,"height":1964}})");
  ASSERT_TRUE(message);
  auto &hello = std::get<control::Hello>(*message);
  EXPECT_EQ(hello.viewerName, "InneisMac-Studio");
  EXPECT_TRUE(hello.hevc);
  EXPECT_EQ(hello.unattendedCredential, "cred");
  ASSERT_TRUE(hello.viewport);
  EXPECT_EQ(hello.viewport->width, 3024);
  EXPECT_FALSE(ParseControl(R"({"type":"hello","protocol":1,"viewerName":"x","decoders":{"h264":true}})"));
  EXPECT_FALSE(ParseControl(R"({"type":"hello","protocol":1,"viewerName":"x","decoders":{"h264":true,"hevc":false},"viewport":{"width":0,"height":5}})"));
}

TEST(StreamProtocol, ReadsWhetherTheViewerTakesRdpUdp) {
  auto parsed = [](const char *extra) {
    return std::get<control::Hello>(*ParseControl(std::string(R"({"type":"hello","protocol":1,"viewerName":"x","decoders":{"h264":true,"hevc":false})") + extra + "}")).rdpUdp;
  };
  EXPECT_FALSE(parsed(""));
  EXPECT_TRUE(parsed(R"(,"rdpUdp":true)"));
  EXPECT_FALSE(parsed(R"(,"rdpUdp":false)"));
  EXPECT_FALSE(ParseControl(R"({"type":"hello","protocol":1,"viewerName":"x","decoders":{"h264":true,"hevc":false},"rdpUdp":"yes"})"));
}

TEST(StreamProtocol, ParsesSelectQualityAndPing) {
  EXPECT_EQ(std::get<control::Select>(*ParseControl(R"({"type":"select","source":{"kind":"display"}})")).kind, "display");
  EXPECT_FALSE(ParseControl(R"({"type":"select","source":{"kind":"printer"}})"));
  auto quality = std::get<control::QualityLimits>(*ParseControl(R"({"type":"quality","maxBitrate":5000000,"maxShortSide":1080,"scale":1})"));
  EXPECT_EQ(quality.quality.maxBitrate, 5'000'000);
  EXPECT_EQ(quality.quality.maxShortSide, 1080);
  EXPECT_EQ(quality.quality.scale, 1);
  EXPECT_FALSE(ParseControl(R"({"type":"quality","scale":3})"));
  EXPECT_FALSE(ParseControl(R"({"type":"quality","maxBitrate":10})"));
  EXPECT_EQ(std::get<control::Ping>(*ParseControl(R"({"type":"ping","t":12.5})")).t, 12.5);
  EXPECT_FALSE(ParseControl(R"({"type":"open-window","windowId":4})"));
  EXPECT_FALSE(ParseControl("not json"));
}

TEST(StreamProtocol, ParsesDesktopInputAndSetsAsideTheRest) {
  auto mouse = std::get<input::Mouse>(*ParseInput(R"({"t":"mouse","button":"right","phase":"down","s":7,"x":0.25,"y":1})"));
  EXPECT_EQ(mouse.button, input::Button::Right);
  EXPECT_TRUE(mouse.down);
  EXPECT_EQ(mouse.s, 7);
  EXPECT_FALSE(ParseInput(R"({"t":"mouse","button":"left","phase":"down","s":1,"x":1.5,"y":0})"));
  EXPECT_FALSE(ParseInput(R"({"t":"mouse","button":"left","phase":"down","s":1.5,"x":0,"y":0})"));
  auto key = std::get<input::Key>(*ParseInput(R"({"t":"key","code":"KeyA","phase":"up","s":9})"));
  EXPECT_EQ(key.code, "KeyA");
  EXPECT_FALSE(key.down);
  EXPECT_TRUE(std::holds_alternative<input::Wheel>(*ParseInput(R"({"t":"wheel","dx":0,"dy":-120,"s":3,"x":0.5,"y":0.5,"phase":"changed"})")));
  EXPECT_TRUE(IsMove(*ParseInput(R"({"t":"mouse-move","s":4,"x":0.1,"y":0.2})")));
  // A streamed window's or a phone's input keeps its place in the order but is not the desktop's.
  EXPECT_TRUE(std::holds_alternative<input::Other>(*ParseInput(R"({"t":"key","code":"KeyA","phase":"down","s":5,"windowId":3})")));
  auto touch = std::get<input::Touch>(*ParseInput(R"({"t":"touch","phase":"move","points":[{"x":0.5,"y":0.25},{"x":1,"y":1}],"s":6})"));
  EXPECT_EQ(touch.phase, input::TouchPhase::Move);
  EXPECT_EQ(touch.x, 0.5);
  EXPECT_TRUE(IsMove(*ParseInput(R"({"t":"touch","phase":"move","points":[{"x":0,"y":0}],"s":6})")));
  EXPECT_FALSE(IsMove(*ParseInput(R"({"t":"touch","phase":"down","points":[{"x":0,"y":0}],"s":6})")));
  EXPECT_FALSE(ParseInput(R"({"t":"touch","phase":"down","points":[],"s":6})"));
  EXPECT_TRUE(std::holds_alternative<input::Other>(*ParseInput(R"({"t":"button","name":"home","phase":"down","s":8})")));
  EXPECT_EQ(SequenceOf(*ParseInput(R"({"t":"button","name":"home","phase":"down","s":8})")), 8);
}

TEST(StreamProtocol, ParsesReceiverReports) {
  auto stats = ParseStats(R"({"t":"rx","delayGradientMs":1.5,"intervalMs":100,"lost":2,"receivedBytes":90000,"receivedPackets":98})");
  ASSERT_TRUE(stats);
  EXPECT_EQ(stats->lost, 2);
  EXPECT_EQ(stats->receivedPackets, 98);
  EXPECT_FALSE(ParseStats(R"({"t":"rx","delayGradientMs":1,"intervalMs":0,"lost":0,"receivedBytes":0,"receivedPackets":0})"));
  EXPECT_FALSE(ParseStats(R"({"t":"rx","delayGradientMs":1,"intervalMs":100,"lost":-1,"receivedBytes":0,"receivedPackets":0})"));
}

TEST(PointerOrder, DropsMovesOlderThanWhatWasApplied) {
  PointerOrder order;
  EXPECT_TRUE(order.AcceptMove(1));
  order.Applied(5);
  EXPECT_FALSE(order.AcceptMove(4));
  EXPECT_FALSE(order.AcceptMove(5));
  EXPECT_TRUE(order.AcceptMove(6));
}

TEST(StreamProtocol, ParsesRdpDragOut) {
  auto drag = std::get<control::RdpDragOut>(*ParseControl(R"({"type":"rdp-drag-out","id":3,"x":3839,"y":700})"));
  EXPECT_EQ(drag.id, 3);
  EXPECT_EQ(drag.x, 3839);
  EXPECT_EQ(drag.y, 700);
  EXPECT_FALSE(ParseControl(R"({"type":"rdp-drag-out","id":3,"x":-1,"y":0})"));
  EXPECT_FALSE(ParseControl(R"({"type":"rdp-drag-out","x":1,"y":0})"));
  EXPECT_FALSE(ParseControl(R"({"type":"rdp-drag-out","id":3,"x":1.5,"y":0})"));
}

TEST(StreamProtocol, ParsesRdpDrop) {
  auto drop = std::get<control::RdpDrop>(
      *ParseControl(R"({"type":"rdp-drop","id":7,"x":1919,"y":0,"names":["a.jpg","Photos 2","\u62a5\u544a.pdf"]})"));
  EXPECT_EQ(drop.id, 7);
  EXPECT_EQ(drop.x, 1919);
  EXPECT_EQ(drop.y, 0);
  EXPECT_EQ(drop.names, (std::vector<std::string>{"a.jpg", "Photos 2", "\xe6\x8a\xa5\xe5\x91\x8a.pdf"}));
  // A name that reaches past the LobeHub drive, or none at all, is no drop.
  for (const char *names : {R"([])", R"(["..\\x"])", R"(["a/b"])", R"([".."])", R"(["c:x"])", R"(["a "])", R"(["a."])", R"([""])",
                            R"(["a\u0001"])", R"([1])"})
    EXPECT_FALSE(ParseControl(std::string(R"({"type":"rdp-drop","id":1,"x":0,"y":0,"names":)") + names + "}")) << names;
  EXPECT_FALSE(ParseControl(R"({"type":"rdp-drop","id":1,"x":-1,"y":0,"names":["a"]})"));
  EXPECT_FALSE(ParseControl(R"({"type":"rdp-drop","id":1,"x":0.5,"y":0,"names":["a"]})"));
  EXPECT_FALSE(ParseControl(R"({"type":"rdp-drop","x":0,"y":0,"names":["a"]})"));
}

TEST(StreamProtocol, TakesDropNamesWindowsCanOpenInTheDrive) {
  EXPECT_TRUE(IsDropName("Report 2.pdf"));
  EXPECT_TRUE(IsDropName(".env"));
  EXPECT_TRUE(IsDropName(std::string(255, 'a')));
  EXPECT_FALSE(IsDropName(std::string(256, 'a')));
  // Two UTF-16 units each: 127 of them fit, 128 do not.
  std::string emoji = "\xf0\x9f\x98\x80";
  std::string fits, over;
  for (int i = 0; i < 127; i++) fits += emoji;
  over = fits + emoji;
  EXPECT_TRUE(IsDropName(fits));
  EXPECT_FALSE(IsDropName(over));
  for (const char *bad : {"", ".", "..", "a\\b", "a/b", "a:b", "a*", "a?", "a\"b", "a<b", "a>b", "a|b", "a.", "a "})
    EXPECT_FALSE(IsDropName(bad)) << bad;
}

TEST(StreamProtocol, TakesAtMostAThousandNamesInOneDrop) {
  auto names = nlohmann::json::array();
  for (size_t i = 0; i < kMaxRdpDropNames; i++) names.push_back("f" + std::to_string(i));
  nlohmann::json message = {{"type", "rdp-drop"}, {"id", 1}, {"x", 0}, {"y", 0}, {"names", names}};
  EXPECT_TRUE(ParseControl(message.dump()));
  message["names"].push_back("one more");
  EXPECT_FALSE(ParseControl(message.dump()));
}

TEST(StreamProtocol, ParsesDropHover) {
  auto hover = std::get<control::DropHover>(*ParseControl(R"({"type":"drop-hover","x":0.25,"y":1})"));
  EXPECT_EQ(hover.x, 0.25);
  EXPECT_EQ(hover.y, 1);
  EXPECT_FALSE(ParseControl(R"({"type":"drop-hover","x":1.5,"y":0})"));
  EXPECT_FALSE(ParseControl(R"({"type":"drop-hover","x":0.5})"));
}

// The viewer asks for the frame rate Windows composes its Remote Desktop session at: 30 or 60.
TEST(StreamProtocol, ParsesRdpFrameRate) {
  EXPECT_EQ(std::get<control::RdpFrameRate>(*ParseControl(R"({"type":"rdp-frame-rate","fps":60})")).fps, 60);
  EXPECT_EQ(std::get<control::RdpFrameRate>(*ParseControl(R"({"type":"rdp-frame-rate","fps":30})")).fps, 30);
  EXPECT_FALSE(ParseControl(R"({"type":"rdp-frame-rate","fps":45})"));
  EXPECT_FALSE(ParseControl(R"({"type":"rdp-frame-rate","fps":"60"})"));
  EXPECT_FALSE(ParseControl(R"({"type":"rdp-frame-rate"})"));
}
