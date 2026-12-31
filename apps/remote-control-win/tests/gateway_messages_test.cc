#include <gtest/gtest.h>

#include <nlohmann/json.hpp>

#include "gateway/GatewayMessages.h"

using nlohmann::json;
using namespace lobe::gateway;

// Mirrors apps/stream-mac Tests/StreamGatewayTests/MessagesTests.swift.

TEST(GatewayMessages, WebSocketUrlKeepsPrefixAndCarriesRouting) {
  Query query{"c1", "pc", "innei-pc", "win32", "stream-host", "2.3.13", "u1", std::nullopt};
  EXPECT_EQ(WebSocketUrl("https://example.com/edge/gw//", query),
            "wss://example.com/edge/gw/ws?connectionId=c1&deviceId=pc&hostname=innei-pc&platform=win32"
            "&channel=stream-host&clientVersion=2.3.13&userId=u1");
  EXPECT_EQ(WebSocketUrl(" http://localhost:8788/ ", Query{"c", "d"}), "ws://localhost:8788/ws?connectionId=c&deviceId=d");
  EXPECT_FALSE(WebSocketUrl("wss://example.com", Query{"c", "d"}));
  EXPECT_FALSE(WebSocketUrl("example.com", Query{"c", "d"}));
}

TEST(GatewayMessages, WebSocketUrlEscapesValuesAndPrefersTheWorkspace) {
  Query query{"c 1", "pc", "Innei's PC", std::nullopt, std::nullopt, std::nullopt, "u1", "w1"};
  EXPECT_EQ(WebSocketUrl("https://gw.example?old=1#frag", query),
            "wss://gw.example/ws?connectionId=c%201&deviceId=pc&hostname=Innei%27s%20PC&workspaceId=w1");
}

TEST(GatewayMessages, AuthMessageMatchesTheTypeScriptClient) {
  AuthMessage auth{Capabilities{true, false}, "1.0", "t", "jwt"};
  EXPECT_EQ(json::parse(Encode(auth)), json::parse(R"({"type":"auth","token":"t","tokenType":"jwt","clientVersion":"1.0",
      "capabilities":{"streaming":{"desktop":true,"simulator":false}}})"));
  EXPECT_EQ(json::parse(Encode(AuthMessage{std::nullopt, std::nullopt, "t", std::nullopt})),
            json::parse(R"({"type":"auth","token":"t"})"));
  EXPECT_EQ(json::parse(EncodeHeartbeat()), json::parse(R"({"type":"heartbeat"})"));
}

TEST(GatewayMessages, SaysItHostsGuestsAndReadsWhatTheirGrantAllows) {
  AuthMessage auth{Capabilities{true, false, true}, std::nullopt, "t", std::nullopt};
  EXPECT_EQ(json::parse(Encode(auth))["capabilities"]["streaming"], (json{{"desktop", true}, {"guests", true}, {"simulator", false}}));
  auto open = [](const std::string &guest) {
    return ParseIncoming(R"({"type":"stream_signal","fromDeviceId":"guest:g1","kind":"open","sessionId":"s1","guest":)" + guest + "}");
  };
  auto read = open(R"({"userId":"u2","name":"Mia","grantId":"g1","access":"control","expiresAt":1766880000000})");
  ASSERT_TRUE(read);
  const auto &guest = std::get<StreamSignalDelivery>(*read).guest;
  ASSERT_TRUE(guest);
  EXPECT_TRUE(guest->control);
  EXPECT_EQ(guest->grantId, "g1");
  EXPECT_EQ(guest->name, "Mia");
  EXPECT_EQ(guest->expiresAt, 1766880000000.0);
  // Only the word itself gives control.
  EXPECT_FALSE(std::get<StreamSignalDelivery>(*open(R"({"grantId":"g1","access":"admin","expiresAt":1})")).guest->control);
  // A grant that cannot be read lets nobody in as one of the owner's devices.
  EXPECT_FALSE(open(R"({"grantId":"g1","access":"view"})"));
  EXPECT_FALSE(open(R"("g1")"));
}

TEST(GatewayMessages, StreamSignalCarriesAnyPayload) {
  StreamSignal signal{"candidate", json{{"candidate", "a=x"}, {"mid", "0"}}, "s-123456789", "mac"};
  EXPECT_EQ(json::parse(Encode(signal)), json::parse(R"({"type":"stream_signal","kind":"candidate","sessionId":"s-123456789",
      "targetDeviceId":"mac","payload":{"candidate":"a=x","mid":"0"}})"));
  EXPECT_EQ(json::parse(Encode(StreamSignal{"close", json(), "s1", "mac"})),
            json::parse(R"({"type":"stream_signal","kind":"close","sessionId":"s1","targetDeviceId":"mac"})"));
}

TEST(GatewayMessages, DecodesDeliveriesWithIceAndRelayLimits) {
  auto incoming = ParseIncoming(R"({"type":"stream_signal","fromDeviceId":"mac","kind":"ice_servers","sessionId":"s1",
      "relayUnavailable":false,"relayQuota":{"bitrateMbps":8,"fileBytes":null,"remainingBytes":1000},
      "iceServers":[{"urls":"stun:stun.cloudflare.com:3478"},
                    {"urls":["turn:turn.example:3478?transport=udp","turns:turn.example:5349"],"username":"u","credential":"p"}]})");
  ASSERT_TRUE(incoming);
  auto *delivery = std::get_if<StreamSignalDelivery>(&*incoming);
  ASSERT_NE(delivery, nullptr);
  EXPECT_EQ(delivery->kind, "ice_servers");
  EXPECT_EQ(delivery->fromDeviceId, "mac");
  ASSERT_TRUE(delivery->iceServers);
  ASSERT_EQ(delivery->iceServers->size(), 2u);
  EXPECT_EQ((*delivery->iceServers)[0].urls, std::vector<std::string>{"stun:stun.cloudflare.com:3478"});
  EXPECT_EQ((*delivery->iceServers)[1].urls.size(), 2u);
  EXPECT_EQ((*delivery->iceServers)[1].username, "u");
  EXPECT_EQ((*delivery->iceServers)[1].credential, "p");
  ASSERT_TRUE(delivery->relayQuota);
  EXPECT_EQ(delivery->relayQuota->bitrateMbps, 8.0);
  EXPECT_FALSE(delivery->relayQuota->fileBytes);
  EXPECT_EQ(delivery->relayQuota->remainingBytes, 1000);
  EXPECT_EQ(delivery->relayUnavailable, false);
}

TEST(GatewayMessages, DecodesRejectsAndControlMessages) {
  auto reject = ParseIncoming(R"({"type":"stream_signal","fromDeviceId":"mac","kind":"reject","sessionId":"s1",
      "payload":{"reason":"busy","activeViewerDeviceId":"air"}})");
  ASSERT_TRUE(reject);
  EXPECT_EQ(std::get<StreamSignalDelivery>(*reject).RejectReason(), "busy");
  EXPECT_TRUE(std::holds_alternative<AuthSuccess>(*ParseIncoming(R"({"type":"auth_success"})")));
  EXPECT_EQ(std::get<AuthFailed>(*ParseIncoming(R"({"type":"auth_failed","reason":"expired"})")).reason, "expired");
  EXPECT_EQ(std::get<AuthFailed>(*ParseIncoming(R"({"type":"auth_failed"})")).reason, "Unknown reason");
  EXPECT_TRUE(std::holds_alternative<HeartbeatAck>(*ParseIncoming(R"({"type":"heartbeat_ack"})")));
  EXPECT_TRUE(std::holds_alternative<AuthExpired>(*ParseIncoming(R"({"type":"auth_expired"})")));
  EXPECT_EQ(std::get<Other>(*ParseIncoming(R"({"type":"tool_call_request"})")).type, "tool_call_request");
  EXPECT_FALSE(ParseIncoming("nope"));
  EXPECT_FALSE(ParseIncoming(R"({"type":"stream_signal","kind":"offer"})"));
}
