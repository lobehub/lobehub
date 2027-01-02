import { describe, expect, it, vi } from 'vitest';

import { handlePageFindKeyDown, isImeComposingKeyEvent, resolvePageFindKey } from './findKeys';

describe('resolvePageFindKey', () => {
  it('maps Enter, Shift+Enter, arrows, and Escape', () => {
    expect(resolvePageFindKey('Enter', false)).toBe('next');
    expect(resolvePageFindKey('Enter', true)).toBe('prev');
    expect(resolvePageFindKey('ArrowDown', false)).toBe('next');
    expect(resolvePageFindKey('ArrowUp', false)).toBe('prev');
    expect(resolvePageFindKey('Escape', false)).toBe('close');
    expect(resolvePageFindKey('a', false)).toBeUndefined();
  });
});

describe('isImeComposingKeyEvent', () => {
  it('treats native composition and Safari keyCode 229 as composing', () => {
    expect(isImeComposingKeyEvent({ keyCode: 13, nativeEvent: { isComposing: true } })).toBe(true);
    expect(isImeComposingKeyEvent({ keyCode: 229, nativeEvent: { isComposing: false } })).toBe(
      true,
    );
    expect(isImeComposingKeyEvent({ keyCode: 13, nativeEvent: { isComposing: false } })).toBe(
      false,
    );
  });
});

describe('handlePageFindKeyDown', () => {
  const createEvent = (overrides: {
    isComposing?: boolean;
    key: string;
    keyCode?: number;
    shiftKey?: boolean;
  }) => ({
    key: overrides.key,
    keyCode: overrides.keyCode ?? 0,
    nativeEvent: {
      isComposing: overrides.isComposing ?? false,
      stopImmediatePropagation: vi.fn(),
    },
    preventDefault: vi.fn(),
    shiftKey: overrides.shiftKey ?? false,
    stopPropagation: vi.fn(),
  });

  it('ignores Enter and Escape during IME composition', () => {
    const onClose = vi.fn();
    const onStep = vi.fn();

    const imeEnter = createEvent({ key: 'Enter', keyCode: 229 });
    const imeEscape = createEvent({ isComposing: true, key: 'Escape' });

    expect(handlePageFindKeyDown(imeEnter, { onClose, onStep })).toBeUndefined();
    expect(handlePageFindKeyDown(imeEscape, { onClose, onStep })).toBeUndefined();
    expect(onStep).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(imeEscape.nativeEvent.stopImmediatePropagation).not.toHaveBeenCalled();
  });

  it('steps on Enter/Shift+Enter and stops native Escape propagation on close', () => {
    const onClose = vi.fn();
    const onStep = vi.fn();

    const nextEvent = createEvent({ key: 'Enter' });
    expect(handlePageFindKeyDown(nextEvent, { onClose, onStep })).toBe('next');
    expect(onStep).toHaveBeenLastCalledWith(1);
    expect(nextEvent.preventDefault).toHaveBeenCalledTimes(1);
    expect(nextEvent.stopPropagation).toHaveBeenCalledTimes(1);
    expect(nextEvent.nativeEvent.stopImmediatePropagation).not.toHaveBeenCalled();

    const prevEvent = createEvent({ key: 'Enter', shiftKey: true });
    expect(handlePageFindKeyDown(prevEvent, { onClose, onStep })).toBe('prev');
    expect(onStep).toHaveBeenLastCalledWith(-1);

    const escapeEvent = createEvent({ key: 'Escape' });
    expect(handlePageFindKeyDown(escapeEvent, { onClose, onStep })).toBe('close');
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(escapeEvent.preventDefault).toHaveBeenCalledTimes(1);
    expect(escapeEvent.stopPropagation).toHaveBeenCalledTimes(1);
    expect(escapeEvent.nativeEvent.stopImmediatePropagation).toHaveBeenCalledTimes(1);
  });
});
