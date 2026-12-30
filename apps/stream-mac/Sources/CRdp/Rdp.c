#include "Context.h"
#include <freerdp/client/cmdline.h>
#include <freerdp/gdi/gdi.h>
#include <freerdp/transport_io.h>
#include <winpr/input.h>
#include <unistd.h>
#include <os/log.h>
#include <freerdp/error.h>
#include <freerdp/session.h>
#include <winpr/wlog.h>
#include <winpr/crypto.h>
#include <string.h>
#include <freerdp/channels/disp.h>
#include <freerdp/channels/drdynvc.h>
#include <freerdp/multitransport.h>

// FreeRDP's warnings and errors go to the system log (subsystem com.lobehub.remote, category rdp),
// where a failed sign-in can be read afterwards: its console appender writes to a stderr nobody sees.
static BOOL log_message(const wLogMessage *message) {
  static os_log_t log;
  if (!log) log = os_log_create("com.lobehub.remote", "rdp");
  os_log_with_type(log, message->Level >= WLOG_ERROR ? OS_LOG_TYPE_ERROR : OS_LOG_TYPE_DEFAULT, "%{public}s: %{public}s",
                   message->FunctionName ? message->FunctionName : "", message->TextString ? message->TextString : "");
  return TRUE;
}

static void route_logs_once(void) {
  wLog *root = WLog_GetRoot();
  wLogCallbacks callbacks = { .message = log_message };
  if (WLog_SetLogAppenderType(root, WLOG_APPENDER_CALLBACK))
    (void)WLog_ConfigureAppender(WLog_GetLogAppender(root), "callbacks", &callbacks);
  (void)WLog_SetLogLevel(root, WLOG_WARN);
}

static void route_logs(void) {
  static pthread_once_t once = PTHREAD_ONCE_INIT;
  pthread_once(&once, route_logs_once);
}

// Never resolve or dial an address (including redirects or reconnects). TLS and CredSSP
// run inside FreeRDP over this one socket pair, all the way to Windows.
static int tunnel(rdpContext *ctx, rdpSettings *settings, const char *host, int port, DWORD timeout) {
  lh_rdp *rdp = (lh_rdp *)ctx;
  int fd = rdp->fd;
  rdp->fd = -1;
  return fd < 0 ? -1 : dup(fd);
}

static int verify(freerdp *instance, const BYTE *data, size_t length, const char *host,
                  UINT16 port, DWORD flags) {
  lh_rdp *rdp = (lh_rdp *)instance->context;
  return rdp->callbacks.verify(rdp->callbacks.user, data, length) ? 1 : 0;
}

static BOOL begin(rdpContext *ctx) {
  ctx->gdi->primary->hdc->hwnd->invalid->null = TRUE;
  return TRUE;
}

static BOOL paint(rdpContext *ctx) {
  lh_rdp *rdp = (lh_rdp *)ctx;
  rdpGdi *gdi = ctx->gdi;
  if (!gdi->primary->hdc->hwnd->invalid->null)
    rdp->callbacks.paint(rdp->callbacks.user, gdi->primary_buffer, gdi->width, gdi->height, gdi->stride);
  return TRUE;
}

static BOOL resize(rdpContext *ctx) {
  UINT32 w = freerdp_settings_get_uint32(ctx->settings, FreeRDP_DesktopWidth);
  UINT32 h = freerdp_settings_get_uint32(ctx->settings, FreeRDP_DesktopHeight);
  return w && h && w <= 8192 && h <= 8192 && gdi_resize(ctx->gdi, w, h);
}

static BOOL session_info(rdpContext *ctx, UINT32 type, const void *data) {
  lh_rdp *rdp = (lh_rdp *)ctx;
  if (rdp->callbacks.signed_in) rdp->callbacks.signed_in(rdp->callbacks.user);
  return TRUE;
}

static BOOL connected(freerdp *instance) {
  if (!gdi_init(instance, PIXEL_FORMAT_BGRX32)) return FALSE;
  rdpUpdate *update = instance->context->update;
  update->BeginPaint = begin;
  update->EndPaint = paint;
  update->DesktopResize = resize;
  update->SaveSessionInfo = session_info;
  return TRUE;
}

static void channel_connected(void *ctx, const ChannelConnectedEventArgs *event) {
  if (strcmp(event->name, CLIPRDR_SVC_CHANNEL_NAME) == 0)
    lh_clipboard_attach(ctx, event->pInterface);
  else if (strcmp(event->name, DISP_DVC_CHANNEL_NAME) == 0)
    lh_display_attach(ctx, event->pInterface);
  else
    freerdp_client_OnChannelConnectedEventHandler(ctx, event);
}

static void channel_disconnected(void *ctx, const ChannelDisconnectedEventArgs *event) {
  if (strcmp(event->name, CLIPRDR_SVC_CHANNEL_NAME) == 0)
    lh_clipboard_attach(ctx, NULL);
  else if (strcmp(event->name, DISP_DVC_CHANNEL_NAME) == 0)
    lh_display_attach(ctx, NULL);
  else
    freerdp_client_OnChannelDisconnectedEventHandler(ctx, event);
}

// RDP-UDP rides the datagram socket the app relays over its own encrypted path; FreeRDP never opens
// a socket or dials an address for it (our patch to multitransport).
static int datagram_connect(rdpContext *ctx) { return lh_rdp_take_datagram((lh_rdp *)ctx); }

lh_rdp *lh_rdp_new(int fd, lh_rdp_callbacks callbacks) {
  route_logs();
  RDP_CLIENT_ENTRY_POINTS entry = { .Size = sizeof(entry), .Version = RDP_CLIENT_INTERFACE_VERSION,
                                    .ContextSize = sizeof(lh_rdp) };
  rdpContext *ctx = freerdp_client_context_new(&entry);
  if (!ctx) return NULL;
  lh_rdp *rdp = (lh_rdp *)ctx;
  pthread_mutex_init(&rdp->lock, NULL);
  rdp->fd = fd;
  rdp->datagram = -1;
  lh_rdp_set_datagram(rdp, -1);
  rdp->callbacks = callbacks;
  ctx->instance->AuthenticateEx = NULL;
  ctx->instance->VerifyX509Certificate = verify;
  ctx->instance->PostConnect = connected;
  rdpTransportIo io = *freerdp_get_io_callbacks(ctx);
  io.TCPConnect = tunnel;
  io.DatagramConnect = datagram_connect;
  if (!freerdp_set_io_callbacks(ctx, &io) ||
      PubSub_SubscribeChannelConnected(ctx->pubSub, channel_connected) < 0 ||
      PubSub_SubscribeChannelDisconnected(ctx->pubSub, channel_disconnected) < 0) {
    lh_rdp_free(rdp);
    return NULL;
  }
  return rdp;
}

void lh_rdp_set_datagram(lh_rdp *rdp, int datagram) {
  if (rdp->datagram >= 0) close(rdp->datagram);
  rdp->datagram = datagram;
  // Multitransport stays advertised (redirection needs it); without a datagram socket FreeRDP
  // declines Windows' Initiate Multitransport Request, as it did before it was built with UDP.
  (void)freerdp_settings_set_bool(rdp->client.context.settings, FreeRDP_SupportMultitransportUdp, datagram >= 0);
}

bool lh_rdp_offers_udp(lh_rdp *rdp) {
  return freerdp_settings_get_bool(rdp->client.context.settings, FreeRDP_SupportMultitransportUdp);
}

int lh_rdp_take_datagram(lh_rdp *rdp) {
  int fd = rdp->datagram;
  rdp->datagram = -1;
  return fd;
}

bool lh_rdp_udp_ready(lh_rdp *rdp) {
  bool ready = freerdp_multitransport_get_tunnel_state(&rdp->client.context, TUNNELTYPE_UDPFECR) == FREERDP_MULTITRANSPORT_TUNNEL_READY;
  if (ready) rdp->udpWasReady = true;
  return ready;
}

bool lh_rdp_ended_by_udp(lh_rdp *rdp) {
  return rdp->udpWasReady && freerdp_get_last_error(&rdp->client.context) == FREERDP_ERROR_CONNECT_TRANSPORT_FAILED;
}

bool lh_rdp_connect(lh_rdp *rdp, const char *domain, const char *name, const char *password,
                    lh_rdp_layout layout, bool clipboard, const char *drive, const char *folder, int datagram) {
  rdpContext *ctx = &rdp->client.context;
  rdpSettings *s = ctx->settings;
  lh_rdp_set_datagram(rdp, datagram);
  if (!freerdp_settings_set_string(s, FreeRDP_ServerHostname, "windows") ||
      !freerdp_settings_set_string(s, FreeRDP_Username, name) ||
      !freerdp_settings_set_string(s, FreeRDP_Domain, domain) ||
      !freerdp_settings_set_string(s, FreeRDP_Password, password) ||
      !freerdp_settings_set_uint32(s, FreeRDP_ProxyType, PROXY_TYPE_IGNORE) ||
      !freerdp_settings_set_bool(s, FreeRDP_ExternalCertificateManagement, TRUE) ||
      !freerdp_settings_set_bool(s, FreeRDP_NlaSecurity, TRUE) ||
      !freerdp_settings_set_bool(s, FreeRDP_TlsSecurity, FALSE) ||
      !freerdp_settings_set_bool(s, FreeRDP_RdpSecurity, FALSE) ||
      !freerdp_settings_set_uint32(s, FreeRDP_DesktopWidth, layout.width) ||
      !freerdp_settings_set_uint32(s, FreeRDP_DesktopHeight, layout.height) ||
      !freerdp_settings_set_uint32(s, FreeRDP_DesktopScaleFactor, layout.desktop_scale) ||
      !freerdp_settings_set_uint32(s, FreeRDP_DeviceScaleFactor, layout.device_scale) ||
      // Display Control (a dynamic channel): the session follows the window's size and scale.
      !freerdp_settings_set_bool(s, FreeRDP_SupportDisplayControl, TRUE) ||
      !freerdp_settings_set_bool(s, FreeRDP_SupportDynamicChannels, TRUE) ||
      !freerdp_settings_set_uint32(s, FreeRDP_ColorDepth, 32) ||
      !freerdp_settings_set_bool(s, FreeRDP_SoftwareGdi, TRUE) ||
      !freerdp_settings_set_bool(s, FreeRDP_NSCodec, TRUE) ||
      !freerdp_settings_set_bool(s, FreeRDP_SupportGraphicsPipeline, TRUE) ||
      !freerdp_settings_set_bool(s, FreeRDP_GfxH264, TRUE) ||
      !freerdp_settings_set_bool(s, FreeRDP_GfxAVC444, TRUE) ||
      !freerdp_settings_set_bool(s, FreeRDP_RedirectClipboard, clipboard)) return false;
  if (drive && *drive) {
    const char *args[] = { "drive", "LobeHub", drive };
    if (!freerdp_client_add_device_channel(s, 3, args)) return false;
  }
  if (folder && *folder) {
    const char *args[] = { "drive", "Transfer", folder };
    if (!freerdp_client_add_device_channel(s, 3, args)) return false;
  }
  return freerdp_connect(ctx->instance);
}

bool lh_rdp_tick(lh_rdp *rdp) {
  rdpContext *ctx = &rdp->client.context;
  HANDLE events[64];
  DWORD n = freerdp_get_event_handles(ctx, events, 64);
  if (!n || freerdp_shall_disconnect_context(ctx)) return false;
  DWORD result = WaitForMultipleObjects(n, events, FALSE, 10);
  return result == WAIT_TIMEOUT || (result != WAIT_FAILED && freerdp_check_event_handles(ctx));
}

void lh_rdp_free(lh_rdp *rdp) {
  rdpContext *ctx = &rdp->client.context;
  lh_rdp_set_datagram(rdp, -1);
  freerdp_disconnect(ctx->instance);
  gdi_free(ctx->instance);
  lh_clipboard_free(rdp);
  lh_display_attach(rdp, NULL);
  pthread_mutex_destroy(&rdp->lock);
  freerdp_client_context_free(ctx);
}

void lh_rdp_mouse(lh_rdp *rdp, UINT16 flags, UINT16 x, UINT16 y) {
  freerdp_input_send_mouse_event(rdp->client.context.input, flags, x, y);
}

void lh_rdp_key(lh_rdp *rdp, UINT16 macKey, bool down) {
  DWORD vk = GetVirtualKeyCodeFromKeycode(macKey, WINPR_KEYCODE_TYPE_APPLE);
  DWORD scan = GetVirtualScanCodeFromVirtualKeyCode(vk, 4);
  if (scan) freerdp_input_send_keyboard_event_ex(rdp->client.context.input, down, FALSE, scan);
}

const char *lh_rdp_client_name(lh_rdp *rdp) {
  const char *name = freerdp_settings_get_string(rdp->client.context.settings, FreeRDP_ClientHostname);
  return name ? name : "";
}

uint32_t lh_rdp_error(lh_rdp *rdp) { return freerdp_get_last_error(&rdp->client.context); }

const char *lh_rdp_error_name(uint32_t code) { return freerdp_get_last_error_name(code); }

bool lh_rdp_crypto_ready(void) {
  static const BYTE md4[16] = { 0xa4, 0x48, 0x01, 0x7a, 0xaf, 0x21, 0xd8, 0x52, 0x5f, 0xc1, 0x0a, 0xe8, 0x7a, 0xa6, 0x72, 0x9d };
  static const BYTE rc4[9] = { 0xbb, 0xf3, 0x16, 0xe8, 0xd9, 0x40, 0xaf, 0x0a, 0xd3 };
  BYTE hash[16] = { 0 }, out[9] = { 0 };
  if (!winpr_Digest(WINPR_MD_MD4, (const BYTE *)"abc", 3, hash, sizeof(hash)) || memcmp(hash, md4, sizeof(md4)) != 0) return false;
  WINPR_RC4_CTX *cipher = winpr_RC4_New((const BYTE *)"Key", 3);
  if (!cipher) return false;
  bool ok = winpr_RC4_Update(cipher, 9, (const BYTE *)"Plaintext", out) && memcmp(out, rc4, sizeof(rc4)) == 0;
  winpr_RC4_Free(cipher);
  return ok;
}
