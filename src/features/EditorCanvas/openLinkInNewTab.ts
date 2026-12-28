import type { MouseEvent } from 'react';

/**
 * Send a click on a link of a read-only body to a new tab.
 *
 * While editing, a link opens from the toolbar shown on hover. A read-only body
 * has no such toolbar, so the click is the only way in. The browser follows the
 * link itself, which keeps modifier keys and `mailto:` working and is never
 * taken for a popup.
 *
 * @returns Whether the click is on a link the browser should follow.
 */
export const openLinkInNewTab = (event: MouseEvent<HTMLElement>): boolean => {
  if (!(event.target instanceof Element)) return false;

  const anchor = event.target.closest<HTMLAnchorElement>('a[href]');
  // An in-page target means nothing in a new tab.
  if (!anchor || anchor.getAttribute('href')?.startsWith('#')) return false;

  anchor.target = '_blank';
  anchor.rel = 'noopener noreferrer';
  return true;
};
