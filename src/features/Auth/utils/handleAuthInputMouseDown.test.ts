/**
 * @vitest-environment happy-dom
 */
import type { MouseEvent } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { handleAuthInputMouseDown } from './handleAuthInputMouseDown';

const createMouseEvent = (target: EventTarget) => {
  const preventDefault = vi.fn();
  return {
    event: { preventDefault, target } as unknown as MouseEvent<HTMLElement>,
    preventDefault,
  };
};

describe('handleAuthInputMouseDown', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('focuses the inner input when clicking the prefix icon inside .lobe-input', () => {
    document.body.innerHTML = `
      <div class="lobe-input">
        <span class="lobe-input__prefix"><svg data-testid="icon"></svg></span>
        <input type="email" />
      </div>
    `;
    const icon = document.querySelector('[data-testid="icon"]')!;
    const input = document.querySelector('input')!;
    const focusSpy = vi.spyOn(input, 'focus');

    const { event, preventDefault } = createMouseEvent(icon);
    handleAuthInputMouseDown(event);

    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(focusSpy).toHaveBeenCalledTimes(1);
  });

  it('does not prevent default when clicking directly on the native input', () => {
    document.body.innerHTML = `
      <div class="lobe-input">
        <input type="email" />
      </div>
    `;
    const input = document.querySelector('input')!;
    const { event, preventDefault } = createMouseEvent(input);

    handleAuthInputMouseDown(event);

    expect(preventDefault).not.toHaveBeenCalled();
  });

  it('prevents blur when clicking the password visibility toggle icon', () => {
    document.body.innerHTML = `
      <div class="lobe-input lobe-input-password">
        <input type="password" />
        <button type="button" class="lobe-input-password__toggle">
          <svg data-testid="eye"></svg>
        </button>
      </div>
    `;
    const eye = document.querySelector('[data-testid="eye"]')!;
    const input = document.querySelector('input')!;
    const focusSpy = vi.spyOn(input, 'focus');

    const { event, preventDefault } = createMouseEvent(eye);
    handleAuthInputMouseDown(event);

    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(focusSpy).not.toHaveBeenCalled();
  });

  it('does not focus a disabled input', () => {
    document.body.innerHTML = `
      <div class="lobe-input">
        <span class="lobe-input__prefix">icon</span>
        <input type="email" disabled />
      </div>
    `;
    const prefix = document.querySelector('.lobe-input__prefix')!;
    const input = document.querySelector('input')!;
    const focusSpy = vi.spyOn(input, 'focus');

    const { event, preventDefault } = createMouseEvent(prefix);
    handleAuthInputMouseDown(event);

    expect(preventDefault).not.toHaveBeenCalled();
    expect(focusSpy).not.toHaveBeenCalled();
  });
});
