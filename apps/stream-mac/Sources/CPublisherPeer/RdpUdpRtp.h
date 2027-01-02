#pragma once

// RDP-UDP datagrams (MS-RDPEUDP) as RTP payloads on the rdp-udp track (design document/rdp-udp-tunnel):
// SRTP on the stream's own ICE and DTLS, no packetizer, pacing, NACK or RTCP, so RDP-UDP's own loss
// recovery and congestion control run alone. Shared by PublisherPeer and ViewerPeer.

#include <chrono>
#include <cstddef>
#include <cstdint>
#include <vector>

#include "PublisherPeer.h"

namespace lobe_rdp_udp {

constexpr const char *kMid = "rdp-udp";
constexpr int kPayloadType = 102;
// The track only carries datagrams for a viewer that asked for it; no decoder ever sees the codec.
constexpr const char *kCodec = "x-lobehub-rdpudp";
constexpr uint32_t kPublisherSsrc = 0x52445055;  // "RDPU"
constexpr uint32_t kViewerSsrc = 0x52445056;
constexpr size_t kMaxDatagram = LSP_RDP_UDP_MAX_DATAGRAM;
constexpr size_t kHeader = 12;

// 90 kHz, from a steady clock: only for reading captures, nothing plays it out.
inline uint32_t Timestamp() {
  auto us = std::chrono::duration_cast<std::chrono::microseconds>(std::chrono::steady_clock::now().time_since_epoch()).count();
  return static_cast<uint32_t>(static_cast<uint64_t>(us) * 9 / 100);
}

// One packet; the sequence number only grows (SRTP's replay check drops a packet it has seen).
inline std::vector<std::byte> Wrap(uint32_t ssrc, uint16_t sequence, const uint8_t *data, size_t size) {
  std::vector<std::byte> out(kHeader + size);
  uint32_t timestamp = Timestamp();
  uint8_t header[kHeader] = {0x80, static_cast<uint8_t>(kPayloadType), static_cast<uint8_t>(sequence >> 8), static_cast<uint8_t>(sequence),
                             static_cast<uint8_t>(timestamp >> 24), static_cast<uint8_t>(timestamp >> 16), static_cast<uint8_t>(timestamp >> 8),
                             static_cast<uint8_t>(timestamp), static_cast<uint8_t>(ssrc >> 24), static_cast<uint8_t>(ssrc >> 16),
                             static_cast<uint8_t>(ssrc >> 8), static_cast<uint8_t>(ssrc)};
  for (size_t i = 0; i < kHeader; i++) out[i] = std::byte(header[i]);
  for (size_t i = 0; i < size; i++) out[kHeader + i] = std::byte(data[i]);
  return out;
}

// The datagram in one of our packets: RTP version 2, our payload type, no padding; false for
// anything else (RTCP, a stray packet, an empty or over-size payload).
inline bool Unwrap(const std::byte *packet, size_t size, const uint8_t **payload, size_t *length) {
  const auto *p = reinterpret_cast<const uint8_t *>(packet);
  if (size <= kHeader || (p[0] >> 6) != 2 || (p[0] & 0x20) || (p[1] & 0x7f) != kPayloadType) return false;
  size_t offset = kHeader + 4 * size_t(p[0] & 0x0f);
  if (p[0] & 0x10) {
    if (offset + 4 > size) return false;
    offset += 4 + 4 * ((size_t(p[offset + 2]) << 8) | p[offset + 3]);
  }
  if (offset >= size || size - offset > kMaxDatagram) return false;
  *payload = p + offset;
  *length = size - offset;
  return true;
}

}  // namespace lobe_rdp_udp
