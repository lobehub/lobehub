import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { aiChatService } from '@/services/aiChat';
import { useNextMessageSuggestionStore } from '@/store/nextMessageSuggestion';

import { useNextMessageGhost } from './useNextMessageGhost';

const KEY = 'main_agt_tpc';
const env = vi.hoisted(() => ({ lastUserId: 'u1' }));

vi.mock('@/services/aiChat', () => ({
  aiChatService: { recordTracingFeedback: vi.fn(async () => {}) },
}));
vi.mock('@/store/chat', () => ({
  useChatStore: (selector: any) =>
    selector({
      dbMessagesMap: {
        [KEY]: [
          { id: env.lastUserId, role: 'user' },
          { id: 'a1', role: 'assistant' },
        ],
      },
    }),
}));
vi.mock('../store', () => ({
  useChatInputStore: (selector: any) => selector({ draftKey: KEY }),
}));

const editor = { focus: vi.fn(), getLexicalEditor: vi.fn(), setDocument: vi.fn() } as any;
const key = (name: string, init: KeyboardEventInit = {}) =>
  new KeyboardEvent('keydown', { key: name, ...init });

const setup = (isEmpty = true) => {
  const isComposingRef = { current: false };
  const view = renderHook(
    (props: { isEmpty: boolean }) => useNextMessageGhost({ editor, isComposingRef, ...props }),
    { initialProps: { isEmpty } },
  );
  return { ...view, isComposingRef };
};
const press = (view: ReturnType<typeof setup>, event: KeyboardEvent) => {
  let consumed = false;
  act(() => {
    consumed = view.result.current.handleKeyDown(event);
  });
  return consumed;
};
const lastFeedback = () => vi.mocked(aiChatService.recordTracingFeedback).mock.lastCall?.[0];

describe('useNextMessageGhost', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    env.lastUserId = 'u1';
    useNextMessageSuggestionStore.setState({
      suggestions: { [KEY]: { text: 'Open the PR', tracingId: 'trace-1', turnId: 'u1' } },
    });
  });

  it('fills the input on Tab, without sending', () => {
    const view = setup();
    expect(view.result.current.text).toBe('Open the PR');

    expect(press(view, key('Tab'))).toBe(true);
    expect(editor.setDocument).toHaveBeenCalledWith('markdown', 'Open the PR', {
      keepHistory: true,
    });
    expect(view.result.current.text).toBeUndefined();
    expect(lastFeedback()).toMatchObject({ signal: 'positive' });
  });

  it('leaves other keys, Shift+Tab and an active input method alone', () => {
    const view = setup();
    expect(press(view, key('ArrowLeft'))).toBe(false);
    expect(press(view, key('v', { metaKey: true }))).toBe(false);
    expect(press(view, key('Tab', { shiftKey: true }))).toBe(false);
    view.isComposingRef.current = true;
    expect(press(view, key('Tab'))).toBe(false);

    expect(view.result.current.text).toBe('Open the PR');
    expect(editor.setDocument).not.toHaveBeenCalled();
  });

  it('closes on Escape, once', () => {
    const view = setup();
    expect(press(view, key('Escape'))).toBe(true);
    expect(view.result.current.text).toBeUndefined();
    expect(press(view, key('Escape'))).toBe(false);
    expect(lastFeedback()).toMatchObject({ signal: 'negative' });
  });

  it('goes away on the first typed key, before the editor reports its content', () => {
    const view = setup();
    expect(press(view, key('a'))).toBe(false);
    expect(view.result.current.text).toBeUndefined();
    expect(lastFeedback()).toMatchObject({ signal: 'neutral', source: 'next_message_typing' });
  });

  it('goes away for good once the input has content, such as a paste', () => {
    const view = setup();
    view.rerender({ isEmpty: false });
    view.rerender({ isEmpty: true });

    expect(view.result.current.text).toBeUndefined();
    expect(lastFeedback()).toMatchObject({ signal: 'neutral', source: 'next_message_typing' });
  });

  it('goes away when an input method starts composing, before the document changes', () => {
    const view = setup();
    act(() => view.result.current.handleCompositionStart());
    expect(view.result.current.text).toBeUndefined();
  });

  it('never shows over a draft and does not count as seen', () => {
    const view = setup(false);
    expect(view.result.current.text).toBeUndefined();
    expect(aiChatService.recordTracingFeedback).not.toHaveBeenCalled();
  });

  it('hides once a newer message exists', () => {
    env.lastUserId = 'u2';
    const view = setup();
    expect(view.result.current.text).toBeUndefined();
    expect(press(view, key('Tab'))).toBe(false);
  });
});
