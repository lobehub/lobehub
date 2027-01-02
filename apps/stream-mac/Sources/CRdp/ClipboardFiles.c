#include "Context.h"
#include <freerdp/utils/cliprdr_utils.h>
#include <winpr/shell.h>

// Copied files in both directions, on FreeRDP's own pieces. Here to Windows: winpr's clipboard
// turns the snapshot's text/uri-list into the file list (folders with everything in them, as
// relative paths), and the file context answers Windows' FILECONTENTS requests from the files,
// opening one at a time and closing it after each read. Windows to here: lazily, see
// lh_rdp_paste_files.

const char lh_file_list_name[] = "FileGroupDescriptorW";

BYTE *lh_files_serialize(wClipboard *system, const char *uris, UINT32 flags, UINT32 *length) {
  *length = 0;
  ClipboardLock(system);
  UINT32 uriList = ClipboardRegisterFormat(system, "text/uri-list");
  UINT32 fileList = ClipboardRegisterFormat(system, lh_file_list_name);
  UINT32 size = 0;
  FILEDESCRIPTORW *descriptors = NULL;
  if (ClipboardSetData(system, uriList, uris, (UINT32)strlen(uris)))
    descriptors = ClipboardGetData(system, fileList, &size);
  ClipboardEmpty(system);
  ClipboardUnlock(system);
  BYTE *packed = NULL;
  if (descriptors && size >= sizeof(FILEDESCRIPTORW) &&
      cliprdr_serialize_file_list_ex(flags, descriptors, size / sizeof(FILEDESCRIPTORW), &packed, length) != 0) {
    packed = NULL;
    *length = 0;
  }
  free(descriptors);
  return packed;
}

UINT lh_files_answer(lh_rdp *rdp, CliprdrClientContext *clip) {
  pthread_mutex_lock(&rdp->lock);
  char *uris = rdp->uris ? strdup(rdp->uris) : NULL;
  pthread_mutex_unlock(&rdp->lock);
  UINT32 length = 0;
  BYTE *list = NULL;
  // The file context indexes the same files in the same order, for the contents asked by index.
  if (uris && cliprdr_file_context_update_client_data(rdp->files, uris, strlen(uris)))
    list = lh_files_serialize(rdp->system, uris, cliprdr_file_context_remote_get_flags(rdp->files), &length);
  free(uris);
  CLIPRDR_FORMAT_DATA_RESPONSE response = {
    .common.msgFlags = list ? CB_RESPONSE_OK : CB_RESPONSE_FAIL, .common.dataLen = length, .requestedFormatData = list
  };
  UINT result = clip->ClientFormatDataResponse(clip, &response);
  free(list);
  return result;
}

typedef struct {
  BYTE *list;
  UINT32 length;
} lh_offer;

static const void *offered(void *user, const char *mime, size_t *size) {
  lh_offer *offer = user;
  *size = 0;
  if (strcmp(mime, lh_file_list_name) != 0) return NULL;
  *size = offer->length;
  return offer->list;
}

// Lazy, not eager: FreeRDP's macOS part puts an empty placeholder for every file on the
// pasteboard, and fills one with FILECONTENTS requests only when an app reads it through file
// coordination (the Finder's paste does). Copying a large folder on Windows costs nothing until it
// is pasted, a copy never pasted is never sent, and the Finder shows the paste's own progress.
bool lh_rdp_paste_files(lh_rdp *rdp) {
  pthread_mutex_lock(&rdp->lock);
  lh_offer offer = { 0 };
  if (rdp->clipboard && rdp->files && rdp->remote && (offer.list = malloc(rdp->remoteLength))) {
    memcpy(offer.list, rdp->remote, rdp->remoteLength);
    offer.length = rdp->remoteLength;
  }
  pthread_mutex_unlock(&rdp->lock);
  if (!offer.list) return false;
  // Files only: no other type, so FreeRDP keeps no data provider that would call `offered` (and
  // its stack `offer`) after this returns.
  const char *types[] = { "text/uri-list" };
  bool ok = cliprdr_file_context_set_local_clipboard_data(rdp->files, offered, &offer, types, 1);
  free(offer.list);
  return ok;
}

uint8_t *lh_rdp_file_list(const char *uris, uint32_t *length) {
  wClipboard *system = ClipboardCreate();
  if (!system) return NULL;
  BYTE *list = lh_files_serialize(system, uris, CB_STREAM_FILECLIP_ENABLED | CB_HUGE_FILE_SUPPORT_ENABLED, length);
  ClipboardDestroy(system);
  return list;
}

// The channel as the file context sees it, keeping the answer it sends.
typedef struct {
  CliprdrClientContext clip;
  CLIPRDR_FILE_CONTENTS_RESPONSE response;
  BYTE *data;
} lh_loopback;

static UINT keep(CliprdrClientContext *clip, const CLIPRDR_FILE_CONTENTS_RESPONSE *response) {
  lh_loopback *loop = (lh_loopback *)clip;
  loop->response = *response;
  loop->data = response->cbRequested ? malloc(response->cbRequested) : NULL;
  if (loop->data) memcpy(loop->data, response->requestedData, response->cbRequested);
  return CHANNEL_RC_OK;
}

int64_t lh_rdp_file_contents(const char *uris, uint32_t index, bool size, uint64_t offset, uint32_t length, uint8_t *out) {
  CliprdrFileContext *files = cliprdr_file_context_new(NULL);
  if (!files) return -1;
  lh_loopback loop = { .clip.ClientFileContentsResponse = keep };
  int64_t result = -1;
  if (cliprdr_file_context_init(files, &loop.clip) && cliprdr_file_context_update_client_data(files, uris, strlen(uris))) {
    CLIPRDR_FILE_CONTENTS_REQUEST request = {
      .streamId = 7, .listIndex = index, .dwFlags = size ? FILECONTENTS_SIZE : FILECONTENTS_RANGE,
      .nPositionLow = (UINT32)offset, .nPositionHigh = (UINT32)(offset >> 32), .cbRequested = size ? 8 : length,
    };
    if (loop.clip.ServerFileContentsRequest(&loop.clip, &request) == CHANNEL_RC_OK && loop.response.streamId == 7 &&
        (loop.response.common.msgFlags & CB_RESPONSE_OK)) {
      if (size && loop.response.cbRequested == 8 && loop.data) {
        INT64 value = 0;
        memcpy(&value, loop.data, 8);
        result = value;
      } else if (!size && loop.response.cbRequested <= length) {
        if (loop.data) memcpy(out, loop.data, loop.response.cbRequested);
        result = loop.response.cbRequested;
      }
    }
  }
  free(loop.data);
  (void)cliprdr_file_context_uninit(files, &loop.clip);
  cliprdr_file_context_free(files);
  return result;
}
