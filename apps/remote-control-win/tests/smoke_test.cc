#include <gtest/gtest.h>

#include <rtc/rtc.hpp>

// The vendored libdatachannel links with its static dependencies and runs on this machine.
TEST(Smoke, CreatesAndClosesAPeerConnection) {
  rtc::Configuration config;
  auto peer = std::make_shared<rtc::PeerConnection>(config);
  auto channel = peer->createDataChannel("control");
  EXPECT_EQ(channel->label(), "control");
  peer->close();
  EXPECT_EQ(peer->state(), rtc::PeerConnection::State::Closed);
}
