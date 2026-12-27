let desktopWindowHidden = false;

export const isPageVisible = (): boolean => {
  if (desktopWindowHidden) return false;
  if (typeof document === 'undefined') return true;
  return !document.hidden && document.visibilityState !== 'hidden';
};

// The desktop window runs with backgroundThrottling disabled, so its document stays "visible"
// while the window is hidden or minimized. The main process reports the real state instead, and a
// synthetic visibilitychange lets SWR and the hand-written pollers re-check isPageVisible().
export const setDesktopWindowHidden = (hidden: boolean) => {
  if (desktopWindowHidden === hidden) return;
  desktopWindowHidden = hidden;
  if (typeof document !== 'undefined') document.dispatchEvent(new Event('visibilitychange'));
};
