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

const targets = new Set<GalleryKeyTarget>();

// Focus wins over hover across all mounted galleries so a reviewer who leaves
// the pointer on one case and Tabs into another still drives the focused case.
const resolveActiveTarget = (): GalleryKeyTarget | undefined => {
  const active = document.activeElement;
  let hovered: GalleryKeyTarget | undefined;
  for (const target of targets) {
    const root = target.root();
    if (!root) continue;
    if (active && root.contains(active)) return target;
    if (!hovered && target.isHovered()) hovered = target;
  }
  return hovered;
};

const onWindowKeyDown = (event: KeyboardEvent) => {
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
