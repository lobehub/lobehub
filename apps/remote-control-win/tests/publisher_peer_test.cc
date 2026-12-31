#include <gtest/gtest.h>

#include <chrono>
#include <condition_variable>
#include <mutex>
#include <string>

#include "PublisherPeer.h"

namespace {

struct Offer {
  std::mutex mutex;
  std::condition_variable ready;
  std::string sdp;
  std::string type;
};

}  // namespace

// The Mac publisher's peer, built for Windows, offers what viewers expect: H.264 on payload 96 with
// the main SSRC (0x4c4f4201), and the DataChannels in one application section.
TEST(PublisherPeer, OffersH264AndTheDataChannels) {
  Offer offer;
  lsp_callbacks callbacks{};
  callbacks.user = &offer;
  callbacks.on_local_description = [](void *user, const char *sdp, const char *type) {
    auto *target = static_cast<Offer *>(user);
    std::lock_guard<std::mutex> lock(target->mutex);
    target->sdp = sdp;
    target->type = type;
    target->ready.notify_all();
  };
  lsp_publisher *publisher = lsp_create(nullptr, 0, "127.0.0.1", callbacks);
  ASSERT_NE(publisher, nullptr) << lsp_last_error();
  ASSERT_EQ(lsp_start(publisher), 0) << lsp_last_error();
  {
    std::unique_lock<std::mutex> lock(offer.mutex);
    ASSERT_TRUE(offer.ready.wait_for(lock, std::chrono::seconds(5), [&] { return !offer.sdp.empty(); }));
  }
  EXPECT_EQ(offer.type, "offer");
  EXPECT_NE(offer.sdp.find("a=rtpmap:96 H264/90000"), std::string::npos) << offer.sdp;
  EXPECT_NE(offer.sdp.find("a=ssrc:1280262657"), std::string::npos) << offer.sdp;
  EXPECT_NE(offer.sdp.find("m=application"), std::string::npos) << offer.sdp;
  lsp_destroy(publisher);
}
