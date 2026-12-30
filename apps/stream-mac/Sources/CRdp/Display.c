#include "Context.h"

// MS-RDPEDISP: once Windows sent its capabilities, a monitor layout resizes and rescales the
// session without reconnecting. Its callbacks run on the dynamic channel's thread.
static UINT caps(DispClientContext *disp, UINT32 monitors, UINT32 areaA, UINT32 areaB) {
  lh_rdp *rdp = disp->custom;
  pthread_mutex_lock(&rdp->lock);
  bool ours = rdp->disp == disp;
  rdp->displayReady = ours;
  pthread_mutex_unlock(&rdp->lock);
  if (ours && rdp->callbacks.display)
    rdp->callbacks.display(rdp->callbacks.user, true, (uint64_t)(monitors ? monitors : 1) * areaA * areaB);
  return CHANNEL_RC_OK;
}

void lh_display_attach(lh_rdp *rdp, DispClientContext *disp) {
  pthread_mutex_lock(&rdp->lock);
  bool was = rdp->displayReady;
  rdp->disp = disp;
  rdp->displayReady = false;
  pthread_mutex_unlock(&rdp->lock);
  if (disp) {
    disp->custom = rdp;
    disp->DisplayControlCaps = caps;
  } else if (was && rdp->callbacks.display) {
    rdp->callbacks.display(rdp->callbacks.user, false, 0);
  }
}

bool lh_rdp_resize(lh_rdp *rdp, lh_rdp_layout layout) {
  pthread_mutex_lock(&rdp->lock);
  DispClientContext *disp = rdp->displayReady ? rdp->disp : NULL;
  pthread_mutex_unlock(&rdp->lock);
  if (!disp || !disp->SendMonitorLayout) return false;
  DISPLAY_CONTROL_MONITOR_LAYOUT monitor = {
    .Flags = DISPLAY_CONTROL_MONITOR_PRIMARY,
    .Width = layout.width,
    .Height = layout.height,
    .DesktopScaleFactor = layout.desktop_scale,
    .DeviceScaleFactor = layout.device_scale,
  };
  return disp->SendMonitorLayout(disp, 1, &monitor) == CHANNEL_RC_OK;
}
