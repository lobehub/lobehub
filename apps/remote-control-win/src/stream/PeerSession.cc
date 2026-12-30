#include "stream/PeerSession.h"

#include <cctype>
#include <regex>

namespace lobe::stream {

std::vector<IceServerSpec> IceServersFrom(const std::vector<gateway::IceServer> &servers) {
  static const std::regex pattern(R"(^(stuns?|turns?):([^:?]+)(?::(\d+))?(?:\?transport=(udp|tcp))?$)", std::regex::icase);
  std::vector<IceServerSpec> out;
  for (const auto &server : servers) {
    for (const auto &url : server.urls) {
      std::smatch match;
      if (!std::regex_match(url, match, pattern)) continue;
      std::string scheme = match[1];
      for (char &c : scheme) c = static_cast<char>(std::tolower(static_cast<unsigned char>(c)));
      if (scheme == "stuns" || scheme == "turns") continue;
      IceServerSpec spec;
      spec.host = match[2];
      int port = match[3].matched ? std::stoi(match[3]) : 3478;
      if (port <= 0 || port > 65535) continue;
      spec.port = static_cast<uint16_t>(port);
      if (scheme == "stun") {
        spec.kind = LSP_ICE_STUN;
      } else {
        std::string transport = match[4];
        for (char &c : transport) c = static_cast<char>(std::tolower(static_cast<unsigned char>(c)));
        spec.kind = transport == "tcp" ? LSP_ICE_TURN_TCP : LSP_ICE_TURN_UDP;
        spec.username = server.username.value_or("");
        spec.password = server.credential.value_or("");
      }
      out.push_back(std::move(spec));
    }
  }
  return out;
}

std::unique_ptr<PeerSession> PeerSession::Create(const std::vector<IceServerSpec> &servers, const std::string &bindAddress,
                                                 Handlers handlers, std::string &error) {
  std::unique_ptr<PeerSession> session(new PeerSession());
  session->handlers_ = std::move(handlers);
  std::vector<lsp_ice_server> list;
  for (const auto &server : servers) {
    lsp_ice_server entry{};
    entry.hostname = server.host.c_str();
    entry.port = server.port;
    entry.kind = server.kind;
    entry.username = server.kind == LSP_ICE_STUN ? nullptr : server.username.c_str();
    entry.password = server.kind == LSP_ICE_STUN ? nullptr : server.password.c_str();
    list.push_back(entry);
  }
  lsp_callbacks callbacks{};
  callbacks.user = session.get();
  callbacks.on_local_description = [](void *user, const char *sdp, const char *type) {
    auto *self = static_cast<PeerSession *>(user);
    if (self->handlers_.localDescription) self->handlers_.localDescription(sdp, type);
  };
  callbacks.on_local_candidate = [](void *user, const char *candidate, const char *mid) {
    auto *self = static_cast<PeerSession *>(user);
    if (self->handlers_.localCandidate) self->handlers_.localCandidate(candidate, mid);
  };
  callbacks.on_state = [](void *user, const char *state) {
    auto *self = static_cast<PeerSession *>(user);
    if (self->handlers_.state) self->handlers_.state(state);
  };
  callbacks.on_channel_message = &PeerSession::OnChannelMessage;
  callbacks.on_channel_close = [](void *user, lsp_channel channel) {
    auto *self = static_cast<PeerSession *>(user);
    if (channel == LSP_CHANNEL_RDP && self->handlers_.rdpClosed) self->handlers_.rdpClosed();
  };
  callbacks.on_keyframe_request = [](void *user) {
    auto *self = static_cast<PeerSession *>(user);
    if (self->handlers_.keyframeRequest) self->handlers_.keyframeRequest();
  };
  callbacks.on_rdp_udp = [](void *user, const uint8_t *data, size_t size) {
    auto *self = static_cast<PeerSession *>(user);
    if (self->handlers_.rdpUdp) self->handlers_.rdpUdp(data, size);
  };
  session->peer_ = lsp_create(list.data(), static_cast<int>(list.size()), bindAddress.empty() ? nullptr : bindAddress.c_str(), callbacks);
  if (!session->peer_) {
    error = lsp_last_error();
    return nullptr;
  }
  return session;
}

PeerSession::~PeerSession() {
  if (peer_) lsp_destroy(peer_);
}

void PeerSession::OnChannelMessage(void *user, lsp_channel channel, const uint8_t *data, size_t size, bool binary) {
  auto *self = static_cast<PeerSession *>(user);
  if (channel == LSP_CHANNEL_CLIPBOARD) {
    if (self->handlers_.clipboard) self->handlers_.clipboard(std::vector<uint8_t>(data, data + size), binary);
    return;
  }
  if (channel == LSP_CHANNEL_FILES) {
    if (self->handlers_.files) self->handlers_.files(std::vector<uint8_t>(data, data + size), binary);
    return;
  }
  if (channel == LSP_CHANNEL_RDP) {
    if (self->handlers_.rdp) self->handlers_.rdp(std::vector<uint8_t>(data, data + size), binary);
    return;
  }
  if (binary) return;
  std::string_view text(reinterpret_cast<const char *>(data), size);
  if (channel == LSP_CHANNEL_CONTROL) {
    auto message = ParseControl(text);
    if (!message) return;
    if (auto *ping = std::get_if<control::Ping>(&*message)) {
      self->SendControl({{"type", "pong"}, {"t", ping->t}});
    } else if (self->handlers_.control) {
      self->handlers_.control(std::move(*message));
    }
  } else if (channel == LSP_CHANNEL_INPUT || channel == LSP_CHANNEL_POINTER) {
    auto message = ParseInput(text);
    if (!message) return;
    {
      std::lock_guard<std::mutex> lock(self->orderMutex_);
      if (channel == LSP_CHANNEL_INPUT) {
        self->order_.Applied(SequenceOf(*message));
      } else if (!IsMove(*message) || !self->order_.AcceptMove(SequenceOf(*message))) {
        // Only moves may come unordered; anything else on the pointer channel is ignored.
        return;
      }
    }
    if (self->handlers_.input) self->handlers_.input(std::move(*message));
  } else if (channel == LSP_CHANNEL_STATS) {
    auto report = ParseStats(text);
    if (report && self->handlers_.stats) self->handlers_.stats(*report);
  }
}

void PeerSession::Start() { lsp_start(peer_); }

void PeerSession::SetRemoteDescription(const std::string &sdp, const std::string &type) {
  lsp_set_remote_description(peer_, sdp.c_str(), type.c_str());
}

void PeerSession::AddRemoteCandidate(const std::string &candidate, const std::string &mid) {
  lsp_add_remote_candidate(peer_, candidate.c_str(), mid.c_str());
}

void PeerSession::SendControl(const nlohmann::json &message) {
  if (!lsp_channel_open(peer_, LSP_CHANNEL_CONTROL)) return;
  std::string text = message.dump(-1, ' ', false, nlohmann::json::error_handler_t::replace);
  lsp_send(peer_, LSP_CHANNEL_CONTROL, reinterpret_cast<const uint8_t *>(text.data()), text.size(), false);
}

bool PeerSession::SendVideo(const AvccAccessUnit &unit, double captureUs) {
  std::vector<uint8_t> payload;
  size_t total = unit.data.size();
  for (const auto &set : unit.paramSets) total += set.size() + 4;
  payload.reserve(total);
  for (const auto &set : unit.paramSets) {
    uint32_t length = static_cast<uint32_t>(set.size());
    payload.push_back(static_cast<uint8_t>(length >> 24));
    payload.push_back(static_cast<uint8_t>(length >> 16));
    payload.push_back(static_cast<uint8_t>(length >> 8));
    payload.push_back(static_cast<uint8_t>(length));
    payload.insert(payload.end(), set.begin(), set.end());
  }
  payload.insert(payload.end(), unit.data.begin(), unit.data.end());
  return lsp_send_video(peer_, LSP_CODEC_H264, payload.data(), payload.size(), static_cast<int64_t>(captureUs));
}

void PeerSession::SetPacing(double bitsPerSecond) { lsp_set_pacing(peer_, bitsPerSecond); }

void PeerSession::SendClipboard(const clipboard::Wire &wire) {
  if (!lsp_channel_open(peer_, LSP_CHANNEL_CLIPBOARD)) return;
  lsp_send(peer_, LSP_CHANNEL_CLIPBOARD, wire.data.data(), wire.data.size(), wire.binary);
}

void PeerSession::SendFiles(const std::string &text) {
  if (!lsp_channel_open(peer_, LSP_CHANNEL_FILES)) return;
  lsp_send(peer_, LSP_CHANNEL_FILES, reinterpret_cast<const uint8_t *>(text.data()), text.size(), false);
}

void PeerSession::SendAudio(const std::vector<uint8_t> &packet, double captureUs) {
  lsp_send_audio(peer_, packet.data(), packet.size(), static_cast<int64_t>(captureUs));
}

std::optional<Link> PeerSession::CurrentLink() {
  char local[512] = {};
  char remote[512] = {};
  if (lsp_selected_pair(peer_, local, sizeof(local), remote, sizeof(remote)) != 0) return std::nullopt;
  return ClassifyLink(local, remote);
}

bool PeerSession::ControlOpen() { return lsp_channel_open(peer_, LSP_CHANNEL_CONTROL); }

bool PeerSession::OpenRdp() { return lsp_open_channel(peer_, LSP_CHANNEL_RDP) == 0; }

bool PeerSession::RdpOpen() { return lsp_channel_open(peer_, LSP_CHANNEL_RDP); }

bool PeerSession::SendRdp(const std::vector<uint8_t> &frame) {
  return lsp_send(peer_, LSP_CHANNEL_RDP, frame.data(), frame.size(), true);
}

bool PeerSession::AddRdpUdp() { return lsp_add_rdp_udp(peer_) == 0; }

bool PeerSession::RdpUdpOpen() { return lsp_rdp_udp_open(peer_); }

bool PeerSession::SendRdpUdp(const uint8_t *data, size_t size) { return lsp_send_rdp_udp(peer_, data, size); }

}  // namespace lobe::stream
