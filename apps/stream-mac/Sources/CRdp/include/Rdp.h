#pragma once
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

typedef struct lh_rdp lh_rdp;
typedef struct {
  void *user;
  bool (*verify)(void *, const uint8_t *pem, size_t length);
  void (*paint)(void *, const uint8_t *pixels, int width, int height, int stride);
  void (*text)(void *, const uint8_t *utf16, size_t length);
  // Windows signed the user in to the desktop (its Save Session Info notice). The first picture can
  // still be its sign-in screen, when the desktop sign-in failed.
  void (*signed_in)(void *);
  // Display Control came up (Windows takes a new size and scale from now on, at most `area` pixels
  // in all) or went away (ready false: the size stays as it is).
  void (*display)(void *, bool ready, uint64_t area);
  // Windows copied files: their packed list (MS-RDPECLIP 2.2.5.2.3), to read before lh_rdp_paste_files.
  void (*files)(void *, const uint8_t *list, size_t length);
} lh_rdp_callbacks;

// A desktop size in pixels and how much Windows scales what it draws: desktop_scale in percent
// (100..500), device_scale one of 100, 140 or 180 (MS-RDPBCGR 2.2.1.3.2, MS-RDPEDISP 2.2.2.2.1).
typedef struct {
  uint32_t width;
  uint32_t height;
  uint32_t desktop_scale;
  uint32_t device_scale;
} lh_rdp_layout;

// Called on the viewer's FreeRDP queue. The connected socket is borrowed.
lh_rdp *lh_rdp_new(int fd, lh_rdp_callbacks callbacks);
// `drive` shows in Windows as This PC › LobeHub, `folder` (optional) as Transfer. `datagram`: one end of
// a connected datagram socket pair the app relays for RDP-UDP, owned from here on, or -1 for TCP only.
bool lh_rdp_connect(lh_rdp *, const char *domain, const char *name, const char *password,
                    lh_rdp_layout layout, bool clipboard, const char *drive, const char *folder, int datagram);
// RDP-UDP: offers it to Windows with this datagram socket (owned from here on), or -1 not to.
void lh_rdp_set_datagram(lh_rdp *, int datagram);
bool lh_rdp_offers_udp(lh_rdp *);
// What FreeRDP's multitransport is handed, once: the socket, then -1.
int lh_rdp_take_datagram(lh_rdp *);
// RDP-UDP's tunnel carries the dynamic channels (graphics among them) now. Call on the FreeRDP queue.
bool lh_rdp_udp_ready(lh_rdp *);
// The connection ended because its RDP-UDP tunnel broke down after it was ready: FreeRDP ends the
// whole connection then, and a new one over TCP only gets the desktop back.
bool lh_rdp_ended_by_udp(lh_rdp *);
// The name Windows shows this Mac by, as in "LobeHub on <name>".
const char *lh_rdp_client_name(lh_rdp *);
bool lh_rdp_tick(lh_rdp *);
void lh_rdp_free(lh_rdp *);
void lh_rdp_mouse(lh_rdp *, uint16_t flags, uint16_t x, uint16_t y);
void lh_rdp_key(lh_rdp *, uint16_t macKey, bool down);
// Asks Windows for this size and scale over Display Control. False while it is not up.
bool lh_rdp_resize(lh_rdp *, lh_rdp_layout layout);
// What was copied here, offered to Windows: UTF-16 text and the copied files as a text/uri-list
// (file:// URLs, one per line). Either can be empty.
void lh_rdp_offer(lh_rdp *, const uint8_t *utf16, size_t length, const char *uris);
// Puts the files Windows copied last on the general pasteboard. Each is fetched from Windows when
// an app (the Finder) reads it. Call on the main thread, while the FreeRDP queue waits for it.
bool lh_rdp_paste_files(lh_rdp *);
// Whether the hashes Windows' sign-in (NTLM) needs work in this process: MD4 and RC4, which
// OpenSSL 3+ only has in a legacy module a signed app cannot load. FreeRDP must carry its own.
bool lh_rdp_crypto_ready(void);
// Why the connection failed or ended (FreeRDP's freerdp_get_last_error), and its name.
uint32_t lh_rdp_error(lh_rdp *);
const char *lh_rdp_error_name(uint32_t code);

// FreeRDP's own file clipboard without a server, for tests: the packed list Windows would be sent
// for a text/uri-list (free() it), and what one of its entries answers a FILECONTENTS request with
// (the size, or the bytes read into `out`; -1 when it fails).
uint8_t *lh_rdp_file_list(const char *uris, uint32_t *length);
int64_t lh_rdp_file_contents(const char *uris, uint32_t index, bool size, uint64_t offset, uint32_t length, uint8_t *out);
