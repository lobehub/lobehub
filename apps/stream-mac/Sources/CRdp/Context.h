#pragma once
#include "Rdp.h"
#include <freerdp/client.h>
#include <freerdp/client/cliprdr.h>
#include <freerdp/client/client_cliprdr_file.h>
#include <freerdp/client/disp.h>
#include <winpr/clipboard.h>
#include <pthread.h>

// A format data request in flight: what it asked for, and for which of Windows' copies.
typedef struct {
  UINT8 kind;
  UINT32 copy;
} lh_asked;

struct lh_rdp {
  rdpClientContext client;
  lh_rdp_callbacks callbacks;
  int fd;
  // RDP-UDP's datagram socket until FreeRDP's multitransport takes it; -1 for none.
  int datagram;
  // RDP-UDP's tunnel was ready at some point of this connection (lh_rdp_udp_ready saw it).
  bool udpWasReady;
  // Guards what CLIPRDR's and DISP's threads share with the FreeRDP queue and the main thread.
  pthread_mutex_t lock;
  CliprdrClientContext *clipboard;
  bool ready;
  // What was copied here: UTF-16 text with its terminator, and the copied files as a text/uri-list.
  BYTE *text;
  UINT32 length;
  char *uris;
  // Windows' copy: its id for the file list, the list as received, and which copy it is.
  UINT32 remoteFiles;
  BYTE *remote;
  UINT32 remoteLength;
  UINT32 copy;
  lh_asked asked[16];
  UINT32 askedFirst, askedCount;
  // winpr's clipboard turns a text/uri-list into the file list; FreeRDP's file context serves the
  // files' contents to Windows and fetches Windows' files when they are pasted here.
  wClipboard *system;
  UINT32 fileFormat;
  CliprdrFileContext *files;
  // Display Control, once Windows said what it takes.
  DispClientContext *disp;
  bool displayReady;
};

void lh_clipboard_attach(lh_rdp *, CliprdrClientContext *);
void lh_clipboard_free(lh_rdp *);
void lh_display_attach(lh_rdp *, DispClientContext *);

extern const char lh_file_list_name[];
// The packed file list for a text/uri-list, with Windows' capability flags; free() it.
BYTE *lh_files_serialize(wClipboard *system, const char *uris, UINT32 flags, UINT32 *length);
// Answers Windows' request for our file list, from the snapshot.
UINT lh_files_answer(lh_rdp *, CliprdrClientContext *);
