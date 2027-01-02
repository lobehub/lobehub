const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable || ['INPUT', 'SELECT', 'TEXTAREA'].includes(target.tagName));

type GalleryKeyEvent = Pick<
  KeyboardEvent,
  'altKey' | 'ctrlKey' | 'defaultPrevented' | 'key' | 'metaKey' | 'shiftKey' | 'target'
>;

export interface GalleryKeyTarget {
  isHovered: () => boolean;
  root: () => HTMLElement | null;
  step: (direction: -1 | 1) => void;
}

/**
 * The image a key moves the gallery by: ←/→ step one picture, anything else
 * (typing in a comment, a modified chord, a key a player already took) stays
 * where it is.
 */
export const galleryStep = (event: GalleryKeyEvent): -1 | 0 | 1 => {
  if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)
    return 0;
  if (isTyping(event.target)) return 0;
  if (event.key === 'ArrowLeft') return -1;
  if (event.key === 'ArrowRight') return 1;
  return 0;
};

const openModal = (): Element | null => {
  const active = document.activeElement;
  return active instanceof Element ? active.closest('[role="dialog"][aria-modal="true"]') : null;
};

/**
 * The image viewer skips ←/→ when focus sits on its chrome buttons (such as
 * right after clicking Previous/Next) and leaves boundary keys unhandled. Route
 * unhandled arrow keys inside the open lightbox to its own prev/next buttons so
 * keyboard switching keeps working and never leaks to galleries behind it.
 */
export const stepLightboxFromChrome = (event: KeyboardEvent): boolean => {
  const direction = galleryStep(event);
  if (direction === 0) return false;
  const target = event.target instanceof Element ? event.target : null;
  const viewer = target?.closest('.lobe-image-viewer-content');
  if (!viewer || target?.closest('[role="menu"], [role="listbox"]')) return false;

  const selector = direction < 0 ? '.lobe-image-viewer-nav-prev' : '.lobe-image-viewer-nav-next';
  const button = viewer.querySelector<HTMLButtonElement>(selector);
  if (!button) return false;
  event.preventDefault();
  if (!button.disabled) button.click();
  return true;
};

const targets = new Set<GalleryKeyTarget>();

// Focus wins over hover across all mounted galleries so a reviewer who leaves
// the pointer on one case and Tabs into another still drives the focused case.
// Galleries obscured by an open modal dialog (such as the fullscreen lightbox)
// never steal arrow keys.
const resolveActiveTarget = (): GalleryKeyTarget | undefined => {
  const active = document.activeElement;
  const modal = openModal();
  let hovered: GalleryKeyTarget | undefined;
  for (const target of targets) {
    const root = target.root();
    if (!root) continue;
    if (modal && !modal.contains(root)) continue;
    if (active && root.contains(active)) return target;
    if (!hovered && target.isHovered()) hovered = target;
  }
  return hovered;
};

const onWindowKeyDown = (event: KeyboardEvent) => {
  if (stepLightboxFromChrome(event)) return;
  const direction = galleryStep(event);
  if (direction === 0) return;
  const target = resolveActiveTarget();
  if (!target) return;
  event.preventDefault();
  target.step(direction);
};

export const subscribeGalleryKeys = (target: GalleryKeyTarget) => {
  if (targets.size === 0) window.addEventListener('keydown', onWindowKeyDown);
  targets.add(target);
  return () => {
    targets.delete(target);
    if (targets.size === 0) window.removeEventListener('keydown', onWindowKeyDown);
  };
};
