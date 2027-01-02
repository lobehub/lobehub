/**
 * @vitest-environment happy-dom
 */
import { HotkeyEnum, HotkeyScopeEnum } from '@lobechat/const/hotkeys';
import { act, renderHook } from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { extractSelectedKeyword, usePageFindBar } from './index';

const hotkeyMock = vi.hoisted(() => ({
  callback: undefined as (() => void) | undefined,
  useHotkeyById: vi.fn(),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('@/hooks/useHotkeys/useHotkeyById', () => ({
  useHotkeyById: (id: string, callback: () => void, options?: unknown) => {
    hotkeyMock.callback = callback;
    hotkeyMock.useHotkeyById(id, callback, options);
    return { id };
  },
}));

describe('extractSelectedKeyword', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    window.getSelection()?.removeAllRanges();
  });

  it('returns a short single-line selection inside the body root', () => {
    const bodyRoot = document.createElement('div');
    bodyRoot.innerHTML = '<p>Hello world</p>';
    document.body.append(bodyRoot);

    const textNode = bodyRoot.querySelector('p')!.firstChild!;
    const range = document.createRange();
    range.setStart(textNode, 0);
    range.setEnd(textNode, 5);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);

    expect(extractSelectedKeyword(bodyRoot)).toBe('Hello');
  });

  it('strips Lexical U+FEFF sentinels from selected inline code phrases', () => {
    const bodyRoot = document.createElement('div');
    bodyRoot.innerHTML = '<p>配置 <code>\uFEFFAPI_KEY\uFEFF</code> 参数</p>';
    document.body.append(bodyRoot);

    const range = document.createRange();
    range.selectNodeContents(bodyRoot.querySelector('p')!);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);

    expect(extractSelectedKeyword(bodyRoot)).toBe('配置 API_KEY 参数');
  });

  it('ignores multi-line selections and selections outside the body root', () => {
    const bodyRoot = document.createElement('div');
    bodyRoot.innerHTML = '<p>Line one\nLine two</p>';
    const outside = document.createElement('p');
    outside.textContent = 'Outside';
    document.body.append(bodyRoot, outside);

    const range = document.createRange();
    range.selectNodeContents(bodyRoot.querySelector('p')!);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    expect(extractSelectedKeyword(bodyRoot)).toBeNull();

    range.selectNodeContents(outside);
    selection.removeAllRanges();
    selection.addRange(range);
    expect(extractSelectedKeyword(bodyRoot)).toBeNull();
  });
});

describe('usePageFindBar', () => {
  beforeEach(() => {
    hotkeyMock.callback = undefined;
    hotkeyMock.useHotkeyById.mockReset();
    document.body.innerHTML = '';
    window.getSelection()?.removeAllRanges();
  });

  it('registers FindInTopic in Files scope and disables it on HTML pages', () => {
    const hostRef = createRef<HTMLElement | null>();
    const scrollContainerRef = createRef<HTMLElement | null>();

    const { rerender } = renderHook(
      ({ disabled }) =>
        usePageFindBar({ disabled, documentId: 'doc-1', hostRef, scrollContainerRef }),
      { initialProps: { disabled: false } },
    );

    expect(hotkeyMock.useHotkeyById).toHaveBeenLastCalledWith(
      HotkeyEnum.FindInTopic,
      expect.any(Function),
      {
        enableOnContentEditable: true,
        enabled: true,
        scopes: [HotkeyScopeEnum.Files],
      },
    );

    rerender({ disabled: true });
    expect(hotkeyMock.useHotkeyById).toHaveBeenLastCalledWith(
      HotkeyEnum.FindInTopic,
      expect.any(Function),
      {
        enableOnContentEditable: true,
        enabled: false,
        scopes: [HotkeyScopeEnum.Files],
      },
    );
  });

  it('opens on Mod+F, yields when obscured, seeds selection, and closes on document switch', () => {
    const host = document.createElement('div');
    const body = document.createElement('div');
    body.innerHTML = '<p>Target phrase</p>';
    host.append(body);
    document.body.append(host);

    const hostRef = createRef<HTMLElement | null>();
    hostRef.current = host;
    const scrollContainerRef = createRef<HTMLElement | null>();
    scrollContainerRef.current = host;

    const { rerender, result } = renderHook(
      ({ documentId }) => usePageFindBar({ documentId, hostRef, scrollContainerRef }),
      { initialProps: { documentId: 'doc-1' } },
    );

    act(() => result.current.bodyRootRef(body));

    // Background page ignores Mod+F while an aria-modal dialog is above it.
    const modal = document.createElement('div');
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    document.body.append(modal);

    act(() => hotkeyMock.callback?.());
    expect(result.current.bar).toBeNull();
    modal.remove();

    const textNode = body.querySelector('p')!.firstChild!;
    const range = document.createRange();
    range.setStart(textNode, 0);
    range.setEnd(textNode, 6);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);

    act(() => hotkeyMock.callback?.());
    expect(result.current.bar).not.toBeNull();
    expect(result.current.bar?.props.value).toBe('Target');

    rerender({ documentId: 'doc-2' });
    expect(result.current.bar).toBeNull();

    // Switching back to the previous document must stay closed.
    rerender({ documentId: 'doc-1' });
    expect(result.current.bar).toBeNull();
  });
});
