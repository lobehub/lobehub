#include "Context.h"
#include <freerdp/utils/cliprdr_utils.h>

// CLIPRDR callbacks run on the channel worker. Share only the opt-in snapshot of what was copied
// (text and the list of copied files), never the pasteboard itself. FreeRDP's file context reads
// the listed files when Windows asks for their contents, and fetches Windows' files on paste.

enum { ASKED_TEXT = 1, ASKED_FILES = 2 };

static lh_rdp *owner(CliprdrClientContext *clip) {
  // cliprdr_file_context_init made the file context the channel's custom pointer.
  return clip->custom ? cliprdr_file_context_get_context(clip->custom) : NULL;
}

// Windows can take files only when both sides stream file contents (CB_STREAM_FILECLIP_ENABLED).
static bool files_stream(lh_rdp *rdp) {
  return (cliprdr_file_context_current_flags(rdp->files) & CB_STREAM_FILECLIP_ENABLED) != 0;
}

static UINT announce(lh_rdp *rdp) {
  CLIPRDR_FORMAT formats[2] = { 0 };
  UINT32 count = 0;
  if (rdp->length) formats[count++].formatId = CF_UNICODETEXT;
  if (rdp->uris && files_stream(rdp)) {
    formats[count].formatId = rdp->fileFormat;
    formats[count++].formatName = (char *)lh_file_list_name;
  }
  // Windows' files offered here before are of no copy any more once ours is announced.
  UINT result = cliprdr_file_context_notify_new_client_format_list(rdp->files);
  if (result != CHANNEL_RC_OK) return result;
  CLIPRDR_FORMAT_LIST list = { .common.msgType = CB_FORMAT_LIST, .numFormats = count, .formats = formats };
  return rdp->clipboard->ClientFormatList(rdp->clipboard, &list);
}

static UINT capabilities(CliprdrClientContext *clip, const CLIPRDR_CAPABILITIES *caps) {
  lh_rdp *rdp = owner(clip);
  if (!rdp) return CHANNEL_RC_OK;
  UINT32 flags = 0;
  const BYTE *at = (const BYTE *)caps->capabilitySets;
  for (UINT32 i = 0; at && i < caps->cCapabilitiesSets; i++) {
    const CLIPRDR_CAPABILITY_SET *set = (const CLIPRDR_CAPABILITY_SET *)at;
    if (set->capabilitySetType == CB_CAPSTYPE_GENERAL)
      flags = ((const CLIPRDR_GENERAL_CAPABILITY_SET *)set)->generalFlags;
    if (!set->capabilitySetLength) break;
    at += set->capabilitySetLength;
  }
  return cliprdr_file_context_remote_set_flags(rdp->files, flags) ? CHANNEL_RC_OK : ERROR_INTERNAL_ERROR;
}

static UINT ready(CliprdrClientContext *clip, const CLIPRDR_MONITOR_READY *event) {
  lh_rdp *rdp = owner(clip);
  if (!rdp) return CHANNEL_RC_OK;
  // Windows' capabilities came before Monitor Ready: file streaming is on if it streams them too.
  CLIPRDR_GENERAL_CAPABILITY_SET general = {
    CB_CAPSTYPE_GENERAL, CB_CAPSTYPE_GENERAL_LEN, CB_CAPS_VERSION_2,
    CB_USE_LONG_FORMAT_NAMES | cliprdr_file_context_current_flags(rdp->files)
  };
  CLIPRDR_CAPABILITIES caps = { .cCapabilitiesSets = 1, .capabilitySets = (CLIPRDR_CAPABILITY_SET *)&general };
  UINT result = clip->ClientCapabilities(clip, &caps);
  if (result != CHANNEL_RC_OK) return result;
  pthread_mutex_lock(&rdp->lock);
  rdp->ready = rdp->clipboard == clip;
  if (rdp->ready) result = announce(rdp);
  pthread_mutex_unlock(&rdp->lock);
  return result;
}

static UINT ask(lh_rdp *rdp, CliprdrClientContext *clip, UINT32 format, UINT8 kind, UINT32 copy) {
  pthread_mutex_lock(&rdp->lock);
  if (rdp->askedCount == 16) { rdp->askedFirst = (rdp->askedFirst + 1) % 16; rdp->askedCount--; }
  rdp->asked[(rdp->askedFirst + rdp->askedCount++) % 16] = (lh_asked){ kind, copy };
  pthread_mutex_unlock(&rdp->lock);
  CLIPRDR_FORMAT_DATA_REQUEST request = { .requestedFormatId = format };
  return clip->ClientFormatDataRequest(clip, &request);
}

static UINT formats(CliprdrClientContext *clip, const CLIPRDR_FORMAT_LIST *list) {
  lh_rdp *rdp = owner(clip);
  if (!rdp) return CHANNEL_RC_OK;
  UINT32 files = 0;
  bool text = false;
  for (UINT32 i = 0; i < list->numFormats; i++) {
    const CLIPRDR_FORMAT *format = &list->formats[i];
    if (format->formatName && strcmp(format->formatName, lh_file_list_name) == 0) files = format->formatId;
    else if (format->formatId == CF_UNICODETEXT) text = true;
  }
  pthread_mutex_lock(&rdp->lock);
  UINT32 copy = ++rdp->copy;
  free(rdp->remote);
  rdp->remote = NULL;
  rdp->remoteLength = 0;
  rdp->remoteFiles = files;
  pthread_mutex_unlock(&rdp->lock);
  // The files of Windows' last copy are no longer what its clipboard holds: their downloads stop.
  UINT result = cliprdr_file_context_notify_new_server_format_list(rdp->files);
  CLIPRDR_FORMAT_LIST_RESPONSE response = { .common.msgFlags = CB_RESPONSE_OK };
  if (result == CHANNEL_RC_OK) result = clip->ClientFormatListResponse(clip, &response);
  if (result != CHANNEL_RC_OK) return result;
  // Explorer names copied files as text too; the files are what was copied. Only their list comes
  // now: each file's contents follow when it is pasted on this Mac.
  if (files && files_stream(rdp)) return ask(rdp, clip, files, ASKED_FILES, copy);
  if (text) return ask(rdp, clip, CF_UNICODETEXT, ASKED_TEXT, copy);
  return CHANNEL_RC_OK;
}

static UINT request(CliprdrClientContext *clip, const CLIPRDR_FORMAT_DATA_REQUEST *request) {
  lh_rdp *rdp = owner(clip);
  if (!rdp) return CHANNEL_RC_OK;
  if (request->requestedFormatId && request->requestedFormatId == rdp->fileFormat) return lh_files_answer(rdp, clip);
  CLIPRDR_FORMAT_DATA_RESPONSE response = { .common.msgFlags = CB_RESPONSE_FAIL };
  pthread_mutex_lock(&rdp->lock);
  if (request->requestedFormatId == CF_UNICODETEXT && rdp->length) {
    response.common.msgFlags = CB_RESPONSE_OK;
    response.common.dataLen = rdp->length;
    response.requestedFormatData = rdp->text;
  }
  UINT result = clip->ClientFormatDataResponse(clip, &response);
  pthread_mutex_unlock(&rdp->lock);
  return result;
}

static UINT receive(CliprdrClientContext *clip, const CLIPRDR_FORMAT_DATA_RESPONSE *response) {
  lh_rdp *rdp = owner(clip);
  if (!rdp) return CHANNEL_RC_OK;
  // Answers come in the order of the requests; one for a copy Windows replaced since is dropped.
  pthread_mutex_lock(&rdp->lock);
  lh_asked asked = { 0 };
  if (rdp->askedCount) {
    asked = rdp->asked[rdp->askedFirst];
    rdp->askedFirst = (rdp->askedFirst + 1) % 16;
    rdp->askedCount--;
  }
  bool current = asked.copy == rdp->copy;
  pthread_mutex_unlock(&rdp->lock);
  UINT32 n = response->common.dataLen;
  const BYTE *data = response->requestedFormatData;
  if (!current || !(response->common.msgFlags & CB_RESPONSE_OK) || !data) return CHANNEL_RC_OK;
  if (asked.kind == ASKED_TEXT && n >= 2 && n <= 10 * 1024 * 1024 && n % 2 == 0) {
    rdp->callbacks.text(rdp->callbacks.user, data, n);
  } else if (asked.kind == ASKED_FILES && n >= 4 && n <= 64 * 1024 * 1024) {
    BYTE *list = malloc(n);
    if (!list) return CHANNEL_RC_OK;
    memcpy(list, data, n);
    pthread_mutex_lock(&rdp->lock);
    if (asked.copy == rdp->copy) {
      free(rdp->remote);
      rdp->remote = list;
      rdp->remoteLength = n;
      list = NULL;
    }
    pthread_mutex_unlock(&rdp->lock);
    if (!list && rdp->callbacks.files) rdp->callbacks.files(rdp->callbacks.user, data, n);
    free(list);
  }
  return CHANNEL_RC_OK;
}

void lh_clipboard_attach(lh_rdp *rdp, CliprdrClientContext *clip) {
  if (!clip) {
    pthread_mutex_lock(&rdp->lock);
    CliprdrClientContext *old = rdp->clipboard;
    rdp->clipboard = NULL;
    rdp->ready = false;
    rdp->askedCount = 0;
    pthread_mutex_unlock(&rdp->lock);
    // Fails a download in progress, waits for it, and takes Windows' files off the pasteboard.
    if (old && rdp->files) (void)cliprdr_file_context_uninit(rdp->files, old);
    return;
  }
  if (!rdp->system) rdp->system = ClipboardCreate();
  if (!rdp->files && (rdp->files = cliprdr_file_context_new(rdp)))
    (void)cliprdr_file_context_set_locally_available(rdp->files, TRUE);
  if (!rdp->system || !rdp->files) return;
  rdp->fileFormat = ClipboardRegisterFormat(rdp->system, lh_file_list_name);
  // The file context first (it takes the channel's custom pointer and its file requests), then
  // ours: by the time Windows' Monitor Ready can reach ready(), this channel is the one in use.
  if (!cliprdr_file_context_init(rdp->files, clip)) return;
  pthread_mutex_lock(&rdp->lock);
  rdp->clipboard = clip;
  rdp->ready = false;
  pthread_mutex_unlock(&rdp->lock);
  clip->MonitorReady = ready;
  clip->ServerCapabilities = capabilities;
  clip->ServerFormatList = formats;
  clip->ServerFormatDataRequest = request;
  clip->ServerFormatDataResponse = receive;
}

void lh_clipboard_free(lh_rdp *rdp) {
  lh_clipboard_attach(rdp, NULL);
  cliprdr_file_context_free(rdp->files);
  rdp->files = NULL;
  if (rdp->system) ClipboardDestroy(rdp->system);
  rdp->system = NULL;
  free(rdp->text);
  free(rdp->uris);
  free(rdp->remote);
}

void lh_rdp_offer(lh_rdp *rdp, const BYTE *bytes, size_t length, const char *uris) {
  pthread_mutex_lock(&rdp->lock);
  free(rdp->text);
  rdp->text = bytes && length && length <= 10 * 1024 * 1024 ? calloc(1, length + 2) : NULL;
  rdp->length = rdp->text ? (UINT32)length + 2 : 0;
  if (rdp->text) memcpy(rdp->text, bytes, length);
  free(rdp->uris);
  rdp->uris = uris && *uris ? strdup(uris) : NULL;
  if (rdp->ready && rdp->clipboard) announce(rdp);
  pthread_mutex_unlock(&rdp->lock);
}
