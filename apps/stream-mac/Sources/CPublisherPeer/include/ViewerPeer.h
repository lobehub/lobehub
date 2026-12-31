#ifndef LOBEHUB_VIEWER_PEER_H
#define LOBEHUB_VIEWER_PEER_H

// The receiving end of a stream, on libdatachannel's C++ API, behind a C interface for Swift. Mirrors
// apps/desktop/src/main/modules/streaming/transport/viewerSession.ts (node-datachannel): it answers the
// publisher's offer, finds the DataChannels by label, and hands raw RTP up for Swift to reassemble.

#include "PublisherPeer.h"

#ifdef __cplusplus
extern "C" {
#endif

typedef struct lsv_viewer lsv_viewer;

typedef enum { LSV_MEDIA_VIDEO = 0, LSV_MEDIA_AUDIO = 1 } lsv_media;

/** Called on libdatachannel's threads; "user" is passed back unchanged. */
typedef struct {
  void *user;
  void (*on_local_description)(void *user, const char *sdp, const char *type);
  void (*on_local_candidate)(void *user, const char *candidate, const char *mid);
  void (*on_state)(void *user, const char *state);
  void (*on_channel_open)(void *user, lsp_channel channel);
  void (*on_channel_close)(void *user, lsp_channel channel);
  void (*on_channel_message)(void *user, lsp_channel channel, const uint8_t *data, size_t size, bool binary);
  void (*on_media_open)(void *user, lsv_media media);
  /** One RTP (or RTCP) packet as received, after SRTP. */
  void (*on_rtp)(void *user, lsv_media media, const uint8_t *data, size_t size);
  /** The publisher's rdp-udp track opened (it adds it by a new offer, for a viewer that asked). */
  void (*on_rdp_udp_open)(void *user);
  /** One RDP-UDP datagram from the publisher. */
  void (*on_rdp_udp)(void *user, const uint8_t *data, size_t size);
} lsv_callbacks;

lsv_viewer *lsv_create(const lsp_ice_server *servers, int count, const char *bind_address, lsv_callbacks callbacks);
int lsv_set_remote_description(lsv_viewer *viewer, const char *sdp, const char *type);
int lsv_add_remote_candidate(lsv_viewer *viewer, const char *candidate, const char *mid);
bool lsv_send(lsv_viewer *viewer, lsp_channel channel, const uint8_t *data, size_t size, bool binary);
bool lsv_channel_open(lsv_viewer *viewer, lsp_channel channel);
/** An RTCP packet (NACK, PLI) on the video track. */
bool lsv_send_video_rtcp(lsv_viewer *viewer, const uint8_t *data, size_t size);
bool lsv_video_open(lsv_viewer *viewer);
/** One RDP-UDP datagram to the publisher; false when the track is not open or it is too big. */
bool lsv_send_rdp_udp(lsv_viewer *viewer, const uint8_t *data, size_t size);
bool lsv_rdp_udp_open(lsv_viewer *viewer);
int lsv_selected_pair(lsv_viewer *viewer, char *local, size_t local_size, char *remote, size_t remote_size);
void lsv_close(lsv_viewer *viewer);
/** Closes and frees; no callback runs after it returns. */
void lsv_destroy(lsv_viewer *viewer);

#ifdef __cplusplus
}
#endif

#endif
