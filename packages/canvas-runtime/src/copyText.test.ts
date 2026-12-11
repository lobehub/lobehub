import { afterEach, describe, expect, it, vi } from 'vitest';

import { copyText } from './copyText';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('copyText', () => {
  it('uses navigator.clipboard.writeText when available', async () => {
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    const createElement = vi.spyOn(document, 'createElement');

    await copyText('hello');

    expect(writeText).toHaveBeenCalledWith('hello');
    expect(createElement).not.toHaveBeenCalled();
  });

  it('falls back to a fixed textarea with preventScroll and restores scroll position', async () => {
    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('NotAllowedError'));
    const execCommand = vi.fn(() => true);
    Object.defineProperty(document, 'execCommand', { configurable: true, value: execCommand });

    const focusCalls: Array<FocusOptions | undefined> = [];
    const origCreateElement = document.createElement.bind(document);
    let createdTextArea: HTMLTextAreaElement | undefined;
    vi.spyOn(document, 'createElement').mockImplementation(((tagName: string, options?: any) => {
      const el = origCreateElement(tagName, options);
      if (tagName.toLowerCase() === 'textarea') {
        createdTextArea = el as HTMLTextAreaElement;
        const origFocus = createdTextArea.focus.bind(createdTextArea);
        createdTextArea.focus = (opts?: FocusOptions) => {
          focusCalls.push(opts);
          origFocus(opts);
        };
      }
      return el;
    }) as typeof document.createElement);

    const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});

    await copyText('hello world');

    expect(execCommand).toHaveBeenCalledWith('copy');
    expect(createdTextArea).toBeDefined();
    expect(createdTextArea!.style.position).toBe('fixed');
    expect(createdTextArea!.style.pointerEvents).toBe('none');
    expect(createdTextArea!.hasAttribute('readonly')).toBe(true);
    expect(focusCalls).toEqual([{ preventScroll: true }]);
    expect(scrollTo).toHaveBeenCalledWith(0, 0);
  });
});
