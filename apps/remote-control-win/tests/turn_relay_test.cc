#include <gtest/gtest.h>

#include <winsock2.h>
#include <ws2tcpip.h>

#include <openssl/evp.h>
#include <openssl/hmac.h>

#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstring>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

#include "stream/PeerSession.h"

namespace {

constexpr uint32_t kCookie = 0x2112A442;
const std::string kUser = "turn-user";
const std::string kPassword = "turn-password";
const std::string kRealm = "test.realm";
const std::string kNonce = "0123456789abcdef";

void Put16(std::vector<uint8_t> &out, uint16_t v) { out.push_back(v >> 8), out.push_back(v & 0xff); }
void Put32(std::vector<uint8_t> &out, uint32_t v) { Put16(out, v >> 16), Put16(out, v & 0xffff); }

void Attribute(std::vector<uint8_t> &out, uint16_t type, const std::vector<uint8_t> &value) {
  Put16(out, type), Put16(out, static_cast<uint16_t>(value.size()));
  out.insert(out.end(), value.begin(), value.end());
  while (out.size() % 4) out.push_back(0);
}

std::vector<uint8_t> Text(const std::string &s) { return {s.begin(), s.end()}; }

std::vector<uint8_t> XorAddress(const sockaddr_in &address) {
  std::vector<uint8_t> v{0, 1};
  Put16(v, ntohs(address.sin_port) ^ (kCookie >> 16));
  Put32(v, ntohl(address.sin_addr.s_addr) ^ kCookie);
  return v;
}

// A STUN message of `type` answering `id`; with a key, MESSAGE-INTEGRITY last.
std::vector<uint8_t> Message(uint16_t type, const uint8_t *id, const std::vector<uint8_t> &attributes, const std::vector<uint8_t> *key) {
  std::vector<uint8_t> out;
  Put16(out, type), Put16(out, 0), Put32(out, kCookie);
  out.insert(out.end(), id, id + 12);
  out.insert(out.end(), attributes.begin(), attributes.end());
  if (key) {
    size_t length = out.size() - 20 + 24;
    out[2] = static_cast<uint8_t>(length >> 8), out[3] = static_cast<uint8_t>(length & 0xff);
    unsigned int size = 0;
    uint8_t mac[EVP_MAX_MD_SIZE];
    HMAC(EVP_sha1(), key->data(), static_cast<int>(key->size()), out.data(), out.size(), mac, &size);
    Attribute(out, 0x0008, std::vector<uint8_t>(mac, mac + size));
  }
  size_t length = out.size() - 20;
  out[2] = static_cast<uint8_t>(length >> 8), out[3] = static_cast<uint8_t>(length & 0xff);
  return out;
}

bool HasAttribute(const uint8_t *data, size_t size, uint16_t wanted) {
  for (size_t at = 20; at + 4 <= size;) {
    uint16_t type = static_cast<uint16_t>(data[at] << 8 | data[at + 1]);
    uint16_t length = static_cast<uint16_t>(data[at + 2] << 8 | data[at + 3]);
    if (type == wanted) return true;
    at += 4 + ((length + 3) & ~3u);
  }
  return false;
}

// A TURN server on loopback that answers the first credential-less Allocate twice with 401, as a
// server does when the request was retransmitted before its answer arrived, then grants the
// credentialed one.
class DuplicatingTurn {
 public:
  DuplicatingTurn() {
    socket_ = ::socket(AF_INET, SOCK_DGRAM, IPPROTO_UDP);
    sockaddr_in address{};
    address.sin_family = AF_INET;
    address.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    ::bind(socket_, reinterpret_cast<sockaddr *>(&address), sizeof(address));
    int length = sizeof(address);
    ::getsockname(socket_, reinterpret_cast<sockaddr *>(&address), &length);
    port_ = ntohs(address.sin_port);
    DWORD timeout = 200;
    ::setsockopt(socket_, SOL_SOCKET, SO_RCVTIMEO, reinterpret_cast<const char *>(&timeout), sizeof(timeout));
    std::string input = kUser + ":" + kRealm + ":" + kPassword;
    key_.resize(EVP_MAX_MD_SIZE);
    unsigned int size = 0;
    EVP_Digest(input.data(), input.size(), key_.data(), &size, EVP_md5(), nullptr);
    key_.resize(size);
    thread_ = std::thread([this] { Run(); });
  }
  ~DuplicatingTurn() {
    stop_ = true;
    thread_.join();
    ::closesocket(socket_);
  }
  uint16_t port() const { return port_; }

 private:
  void Run() {
    uint8_t buffer[2048];
    bool duplicated = false;
    while (!stop_) {
      sockaddr_in from{};
      int fromLength = sizeof(from);
      int size = ::recvfrom(socket_, reinterpret_cast<char *>(buffer), sizeof(buffer), 0, reinterpret_cast<sockaddr *>(&from), &fromLength);
      if (size < 20) continue;
      uint16_t type = static_cast<uint16_t>(buffer[0] << 8 | buffer[1]);
      if (type != 0x0003) continue;  // Allocate requests only
      const uint8_t *id = buffer + 8;
      auto send = [&](const std::vector<uint8_t> &message) {
        ::sendto(socket_, reinterpret_cast<const char *>(message.data()), static_cast<int>(message.size()), 0,
                 reinterpret_cast<sockaddr *>(&from), fromLength);
      };
      if (!HasAttribute(buffer, size, 0x0008)) {
        std::vector<uint8_t> attributes;
        Attribute(attributes, 0x0009, {0, 0, 4, 1, 'U', 'n', 'a', 'u', 't', 'h', 'o', 'r', 'i', 'z', 'e', 'd'});
        Attribute(attributes, 0x0014, Text(kRealm));
        Attribute(attributes, 0x0015, Text(kNonce));
        auto unauthorized = Message(0x0113, id, attributes, nullptr);
        send(unauthorized);
        if (!duplicated) send(unauthorized), duplicated = true;
        continue;
      }
      sockaddr_in relayed = from;
      relayed.sin_port = htons(static_cast<uint16_t>(ntohs(from.sin_port) + 1));
      std::vector<uint8_t> attributes;
      Attribute(attributes, 0x0016, XorAddress(relayed));
      Attribute(attributes, 0x0020, XorAddress(from));
      std::vector<uint8_t> lifetime;
      Put32(lifetime, 600);
      Attribute(attributes, 0x000D, lifetime);
      send(Message(0x0103, id, attributes, &key_));
    }
  }

  SOCKET socket_ = INVALID_SOCKET;
  uint16_t port_ = 0;
  std::vector<uint8_t> key_;
  std::atomic<bool> stop_{false};
  std::thread thread_;
};

}  // namespace

// Cloudflare's TURN answers every retransmitted copy of the first Allocate with 401. libjuice once
// read the second 401 as its credentials being refused and gave up the relay, so a PC reachable only
// through TURN never connected.
TEST(TurnRelay, ARelayIsGatheredWhenTheServerAnswersTheFirstAllocateTwice) {
  WSADATA wsa;
  ASSERT_EQ(WSAStartup(MAKEWORD(2, 2), &wsa), 0);
  {
    DuplicatingTurn turn;
    lobe::stream::IceServerSpec server;
    server.host = "127.0.0.1";
    server.port = turn.port();
    server.kind = LSP_ICE_TURN_UDP;
    server.username = kUser;
    server.password = kPassword;

    std::mutex mutex;
    std::condition_variable changed;
    std::vector<std::string> candidates;
    lobe::stream::PeerSession::Handlers handlers;
    handlers.localCandidate = [&](std::string candidate, std::string) {
      std::lock_guard<std::mutex> lock(mutex);
      candidates.push_back(std::move(candidate));
      changed.notify_all();
    };
    std::string error;
    auto session = lobe::stream::PeerSession::Create({server}, "127.0.0.1", handlers, error);
    ASSERT_TRUE(session) << error;
    session->Start();
    std::unique_lock<std::mutex> lock(mutex);
    bool relayed = changed.wait_for(lock, std::chrono::seconds(8), [&] {
      for (const auto &candidate : candidates)
        if (candidate.find("typ relay") != std::string::npos) return true;
      return false;
    });
    std::string seen;
    for (const auto &candidate : candidates) seen += candidate + "\n";
    EXPECT_TRUE(relayed) << "candidates:\n" << seen;
  }
  WSACleanup();
}
