#pragma once

#include <cstdint>
#include <functional>
#include <memory>
#include <mutex>
#include <nlohmann/json.hpp>
#include <optional>
#include <string>
#include <vector>

#include "H264.h"
#include "PublisherPeer.h"
#include "gateway/GatewayMessages.h"
#include "stream/Clipboard.h"
#include "stream/Policy.h"
#include "stream/StreamProtocol.h"

namespace lobe::stream {

// One ICE server in libdatachannel's structured form.
struct IceServerSpec {
  std::string host;
  uint16_t port = 0;
  lsp_ice_kind kind = LSP_ICE_STUN;
  std::string username;
  std::string password;
};

// transport/iceServers.ts toRtcIceServers without TURN over TLS (turns:), which libjuice cannot
// speak and this publisher does not tunnel; stuns: is dropped too.
std::vector<IceServerSpec> IceServersFrom(const std::vector<gateway::IceServer> &servers);

// The sending end of a stream over the publisher peer shared with the Mac (CPublisherPeer): answers
// pings, orders input across the reliable and lossy channels, and surfaces control, input, receiver
// reports and keyframe requests. Handlers run on libdatachannel's threads.
class PeerSession {
 public:
  struct Handlers {
    std::function<void(std::string sdp, std::string type)> localDescription;
    std::function<void(std::string candidate, std::string mid)> localCandidate;
    std::function<void(std::string state)> state;
    std::function<void(ControlMessage)> control;
    std::function<void(InputMessage)> input;
    std::function<void(CongestionSignal)> stats;
    std::function<void()> keyframeRequest;
    // A message on the clipboard channel: JSON text, or a chunk of contents.
    std::function<void(std::vector<uint8_t> data, bool binary)> clipboard;
    // A message on the files channel: JSON text, or a chunk of the file on offer.
    std::function<void(std::vector<uint8_t> data, bool binary)> files;
    // A frame on rdp-v1, once OpenRdp opened it; then its close.
    std::function<void(std::vector<uint8_t> data, bool binary)> rdp;
    std::function<void()> rdpClosed;
    // One RDP-UDP datagram the viewer sent on the rdp-udp track (AddRdpUdp).
    std::function<void(const uint8_t *data, size_t size)> rdpUdp;
  };

  // Null with `error` set when the PeerConnection cannot be made. `bindAddress` keeps ICE on one
  // local address (tests use 127.0.0.1).
  static std::unique_ptr<PeerSession> Create(const std::vector<IceServerSpec> &servers, const std::string &bindAddress,
                                             Handlers handlers, std::string &error);
  ~PeerSession();

  // Makes the offer.
  void Start();
  void SetRemoteDescription(const std::string &sdp, const std::string &type);
  void AddRemoteCandidate(const std::string &candidate, const std::string &mid);
  void SendControl(const nlohmann::json &message);
  // One H.264 access unit with its parameter sets put in front; false when not handed over.
  bool SendVideo(const AvccAccessUnit &unit, double captureUs);
  void SetPacing(double bitsPerSecond);
  void SendClipboard(const clipboard::Wire &wire);
  // JSON text on the files channel.
  void SendFiles(const std::string &text);
  // One 20 ms Opus packet on the audio track.
  void SendAudio(const std::vector<uint8_t> &packet, double captureUs);
  std::optional<Link> CurrentLink();
  bool ControlOpen();
  // Opens rdp-v1 on the connected session; older viewers ignore a channel they never asked for.
  bool OpenRdp();
  bool RdpOpen();
  // One binary frame on rdp-v1; false when it could not be handed over.
  bool SendRdp(const std::vector<uint8_t> &frame);
  // Adds the rdp-udp track by a new offer (sent through localDescription), only for a viewer that
  // said it takes one; again is a no-op.
  bool AddRdpUdp();
  bool RdpUdpOpen();
  // One RDP-UDP datagram to the viewer; false when the track is not open or it is too big.
  bool SendRdpUdp(const uint8_t *data, size_t size);

 private:
  PeerSession() = default;
  static void OnChannelMessage(void *user, lsp_channel channel, const uint8_t *data, size_t size, bool binary);

  lsp_publisher *peer_ = nullptr;
  Handlers handlers_;
  std::mutex orderMutex_;
  PointerOrder order_;
};

}  // namespace lobe::stream
