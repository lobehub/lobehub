const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable || ['INPUT', 'SELECT', 'TEXTAREA'].includes(target.tagName));

type GalleryKeyEvent = Pick<
  KeyboardEvent,
  'altKey' | 'ctrlKey' | 'defaultPrevented' | 'key' | 'metaKey' | 'shiftKey' | 'target'
>;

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
