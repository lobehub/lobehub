#include <gtest/gtest.h>

#include <nlohmann/json.hpp>

#include "media/DragCatch.h"

using nlohmann::json;
using namespace lobe::media;

TEST(DragCatch, AnswersWithTheFilesThenWhetherTheyWereCopied) {
  auto files = json::parse(CaughtLine({{"a.jpg", 12, false}, {"\xe6\x8a\xa5\xe5\x91\x8a", 0, true}}));
  EXPECT_EQ(files, (json{{"files", {{{"name", "a.jpg"}, {"size", 12}, {"folder", false}},
                                    {{"name", "\xe6\x8a\xa5\xe5\x91\x8a"}, {"size", 0}, {"folder", true}}}}}));
  EXPECT_EQ(json::parse(CaughtLine({})), (json{{"files", json::array()}}));
  EXPECT_EQ(json::parse(CopiedLine(true, "ignored")), (json{{"copied", true}}));
  EXPECT_EQ(json::parse(CopiedLine(false, "disk full")), (json{{"copied", false}, {"error", "disk full"}}));
  // One line each: the publisher reads them as lines.
  EXPECT_EQ(CaughtLine({}).back(), '\n');
  EXPECT_EQ(CopiedLine(true, "").back(), '\n');
}

TEST(DragCatch, TakesOnlyNamesThatStayInTheViewersFolder) {
  EXPECT_TRUE(IsCaughtName("a.jpg"));
  EXPECT_TRUE(IsCaughtName("Photos 2"));
  for (const char *name : {"", ".", "..", "a/b", "a\\b", "c:x", "a\x01"}) EXPECT_FALSE(IsCaughtName(name)) << name;
}
