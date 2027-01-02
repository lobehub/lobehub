import type { MouseEvent } from 'react';

const INTERACTIVE_SELECTOR = 'input, textarea, button, a';
const PASSWORD_TOGGLE_SELECTOR = '.lobe-input-password__toggle';

/**
 * Prevents two dead-click / rage-click pitfalls in `@lobehub/ui` auth inputs:
 * 1. Clicking the password visibility toggle blurs the `<input>`, stealing focus
 *    and prematurely firing field blur handlers.
 * 2. Clicking non-input areas inside `.lobe-input` (prefix icon, outer padding)
 *    leaves focus on `document.body` instead of focusing the native `<input>`.
 */
export const handleAuthInputMouseDown = (event: MouseEvent<HTMLElement>) => {
  const target = event.target as HTMLElement | null;
  if (!target) return;

  if (target.closest(PASSWORD_TOGGLE_SELECTOR)) {
    event.preventDefault();
    return;
  }

  const inputShell = target.closest('.lobe-input');
  if (!inputShell || target.closest(INTERACTIVE_SELECTOR)) return;

  const input = inputShell.querySelector<HTMLInputElement>('input:not([disabled])');
  if (input) {
    event.preventDefault();
    input.focus();
  }
};
