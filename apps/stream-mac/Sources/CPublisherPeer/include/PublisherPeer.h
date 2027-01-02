#ifndef LOBEHUB_PUBLISHER_PEER_H
#define LOBEHUB_PUBLISHER_PEER_H

// The sending end of a stream, on libdatachannel's C++ API, behind a C interface for Swift. Mirrors
// apps/desktop/src/main/modules/streaming/transport/publisherSession.ts (node-datachannel): the same
// SDP, SSRCs, payload types, DataChannels and packetizer chain, so legacy viewers connect unchanged.

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef struct lsp_publisher lsp_publisher;

/** DataChannels the publisher opens, in creation order; the viewer finds them by label. */
typedef enum {
  LSP_CHANNEL_CLIPBOARD = 0,
  LSP_CHANNEL_CONTROL = 1,
  LSP_CHANNEL_FILES = 2,
  LSP_CHANNEL_INPUT = 3,
  LSP_CHANNEL_POINTER = 4,
  LSP_CHANNEL_STATS = 5,
  LSP_CHANNEL_RDP = 6, // optional, Windows publishers only
  LSP_CHANNEL_COUNT = 7,
} lsp_channel;

typedef enum { LSP_CODEC_H264 = 0, LSP_CODEC_H265 = 1 } lsp_codec;

typedef enum { LSP_ICE_STUN = 0, LSP_ICE_TURN_UDP = 1, LSP_ICE_TURN_TCP = 2, LSP_ICE_TURN_TLS = 3 } lsp_ice_kind;

typedef struct {
  const char *hostname;
  uint16_t port;
  lsp_ice_kind kind;
  const char *username; /* TURN only */
  const char *password; /* TURN only */
} lsp_ice_server;

/** Called on libdatachannel's threads; "user" is passed back unchanged. */
typedef struct {
  void *user;
  void (*on_local_description)(void *user, const char *sdp, const char *type);
  void (*on_local_candidate)(void *user, const char *candidate, const char *mid);
  /** new, connecting, connected, disconnected, failed or closed. */
  void (*on_state)(void *user, const char *state);
  void (*on_channel_open)(void *user, lsp_channel channel);
  void (*on_channel_message)(void *user, lsp_channel channel, const uint8_t *data, size_t size, bool binary);
  /** The viewer sent a PLI or FIR for the main stream. */
  void (*on_keyframe_request)(void *user);
  /** The viewer sent a PLI or FIR for a window stream added with lsp_add_stream. */
  void (*on_stream_keyframe_request)(void *user, uint32_t ssrc);
  /** A channel closed: the viewer closed it, or the connection went. */
  void (*on_channel_close)(void *user, lsp_channel channel);
  /** One RDP-UDP datagram the viewer sent on the rdp-udp track (lsp_add_rdp_udp). */
  void (*on_rdp_udp)(void *user, const uint8_t *data, size_t size);
} lsp_callbacks;

/** The largest RDP-UDP datagram the rdp-udp track carries (RDP-UDP's own MTU is at most 1232). */
#define LSP_RDP_UDP_MAX_DATAGRAM 1400u

/** "bind_address" may be NULL (every interface) or one local address, such as 127.0.0.1. */
lsp_publisher *lsp_create(const lsp_ice_server *servers, int count, const char *bind_address, lsp_callbacks callbacks);
/** Creates the offer; call once the callbacks' "user" is ready to be called. */
int lsp_start(lsp_publisher *publisher);
int lsp_set_remote_description(lsp_publisher *publisher, const char *sdp, const char *type);
int lsp_add_remote_candidate(lsp_publisher *publisher, const char *candidate, const char *mid);
/** Switches the packetizer; each codec keeps its SSRC and sequence numbers for the session. */
void lsp_use_codec(lsp_publisher *publisher, lsp_codec codec);
/** Paces video at a new rate; the packetizers are rebuilt over the same configs. */
void lsp_set_pacing(lsp_publisher *publisher, double bits_per_second);
/**
 * One AVCC access unit (4-byte lengths) in "codec", parameter sets already prefixed. False when not
 * sent: the track is not open, or the frame is in another codec than the one in use (an encoder
 * still draining after a switch), which the other codec's packetizer would mangle.
 */
bool lsp_send_video(lsp_publisher *publisher, lsp_codec codec, const uint8_t *data, size_t size, int64_t capture_us);
/** The SSRCs window streams may use: LSP_WINDOW_SLOTS of them from LSP_WINDOW_SSRC_BASE. */
#define LSP_WINDOW_SSRC_BASE 0x4c4f4300u
#define LSP_WINDOW_SLOTS 16u
/** The SSRCs apps' sounds may use (lsp_add_audio_stream), on the audio track. */
#define LSP_APP_AUDIO_SSRC_BASE 0x4c4f4400u
#define LSP_APP_AUDIO_SLOTS 16u

/**
 * A window stream on the video track with its own SSRC and codec, its own packetizer, sender reports
 * and NACK storage; the viewer learns which window it carries from a control message. False when the
 * SSRC is taken or outside the window pool.
 */
bool lsp_add_stream(lsp_publisher *publisher, uint32_t ssrc, lsp_codec codec);
void lsp_remove_stream(lsp_publisher *publisher, uint32_t ssrc);
/** How many packets of `ssrc` (a main or a window stream) were sent again for a NACK. */
uint64_t lsp_resent_packets(lsp_publisher *publisher, uint32_t ssrc);
/** One AVCC access unit on a window stream, as lsp_send_video. */
bool lsp_send_stream(lsp_publisher *publisher, uint32_t ssrc, const uint8_t *data, size_t size, int64_t capture_us);
/** One app's sound on the audio track, under its own SSRC from the app pool; false when taken. */
bool lsp_add_audio_stream(lsp_publisher *publisher, uint32_t ssrc);
void lsp_remove_audio_stream(lsp_publisher *publisher, uint32_t ssrc);
/** One 20 ms Opus packet of an app's sound. */
bool lsp_send_audio_stream(lsp_publisher *publisher, uint32_t ssrc, const uint8_t *data, size_t size, int64_t capture_us);
/** One 20 ms Opus packet. */
bool lsp_send_audio(lsp_publisher *publisher, const uint8_t *data, size_t size, int64_t capture_us);
bool lsp_send(lsp_publisher *publisher, lsp_channel channel, const uint8_t *data, size_t size, bool binary);
/**
 * Opens an optional channel (LSP_CHANNEL_RDP, reliable and ordered) on a connected publisher, in
 * band, without a new offer. 0 when it is opening or already open; on_channel_open follows.
 */
int lsp_open_channel(lsp_publisher *publisher, lsp_channel channel);
bool lsp_channel_open(lsp_publisher *publisher, lsp_channel channel);
/**
 * RDP-UDP: adds the rdp-udp track (send and receive, raw RTP) and makes a new offer
 * (on_local_description), only for a viewer that said it takes one. 0 when added or already there.
 */
int lsp_add_rdp_udp(lsp_publisher *publisher);
/** One RDP-UDP datagram to the viewer; false when the track is not open or the datagram too big. */
bool lsp_send_rdp_udp(lsp_publisher *publisher, const uint8_t *data, size_t size);
bool lsp_rdp_udp_open(lsp_publisher *publisher);
bool lsp_video_open(lsp_publisher *publisher);
/** The selected pair's candidate lines. Returns 0 once ICE has settled, -1 before. */
int lsp_selected_pair(lsp_publisher *publisher, char *local, size_t local_size, char *remote, size_t remote_size);
/** Sends libdatachannel's log at "level" (0 none … 6 verbose) to stderr. */
/// libdatachannel's log at `level` and above, to stderr and, when set, to `on_line` too (from
/// libdatachannel's threads).
void lsp_init_logger(int level, void (*on_line)(const char *message));
/** The last error message of a call that failed on this thread. */
const char *lsp_last_error(void);
void lsp_close(lsp_publisher *publisher);
/** Closes and frees; no callback runs after it returns. */
void lsp_destroy(lsp_publisher *publisher);

#ifdef __cplusplus
}
#endif

#endif
