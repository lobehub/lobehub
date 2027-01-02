import { act, renderHook } from '@testing-library/react';
import { $createParagraphNode, $createTextNode, $getRoot, createEditor } from 'lexical';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { aiChatService } from '@/services/aiChat';
import { useNextMessageSuggestionStore } from '@/store/nextMessageSuggestion';

import { useNextMessageGhost } from './useNextMessageGhost';

const KEY = 'main_agt_tpc';
const env = vi.hoisted(() => ({ available: true, lastUserId: 'u1', switchedOn: true }));

vi.mock('@/services/aiChat', () => ({
  aiChatService: { generateJSON: vi.fn(), recordTracingFeedback: vi.fn(async () => {}) },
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
vi.mock('@/hooks/useNextMessageSuggestionAvailable', () => ({
  useNextMessageSuggestionAvailable: () => env.available,
}));
vi.mock('@/store/user', () => ({ useUserStore: (selector: any) => selector({}) }));
vi.mock('@/store/user/selectors', () => ({
  systemAgentSelectors: { nextMessageSuggestion: () => ({ enabled: env.switchedOn }) },
}));
vi.mock('../store', () => ({
  useChatInputStore: (selector: any) => selector({ draftKey: KEY }),
}));

const lexical = createEditor();
/** What is in the input right now, ahead of the state the editor reports. */
const setContent = (text: string) =>
  lexical.update(
    () => {
      const paragraph = $createParagraphNode();
      if (text) paragraph.append($createTextNode(text));
      $getRoot().clear().append(paragraph);
    },
    { discrete: true },
  );
const editor = { focus: vi.fn(), getLexicalEditor: () => lexical, setDocument: vi.fn() } as any;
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
    setContent('');
    env.available = true;
    env.lastUserId = 'u1';
    env.switchedOn = true;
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

  it('comes back once what the user wrote is cleared, and Tab still takes it', () => {
    const view = setup();
    setContent('a');
    view.rerender({ isEmpty: false });
    expect(press(view, key('Tab'))).toBe(false);

    // Ready at once, before `isEmpty` reports the cleared input.
    setContent('');
    expect(view.result.current.text).toBe('Open the PR');
    expect(press(view, key('Tab'))).toBe(true);
    expect(aiChatService.recordTracingFeedback).toHaveBeenCalledTimes(1);
    expect(lastFeedback()).toMatchObject({ signal: 'positive' });
  });

  it.each(['a', ' '])('leaves Tab and Escape alone right after typing "%s"', (typed) => {
    const view = setup();
    setContent(typed);

    expect(press(view, key('Tab'))).toBe(false);
    expect(press(view, key('Escape'))).toBe(false);
    expect(editor.setDocument).not.toHaveBeenCalled();
  });

  it('takes a ready suggestion away once suggestions are turned off', () => {
    env.switchedOn = false;
    const view = setup();

    expect(view.result.current.text).toBeUndefined();
    expect(press(view, key('Tab'))).toBe(false);
    expect(useNextMessageSuggestionStore.getState().suggestions).toEqual({});

    env.switchedOn = true;
    view.rerender({ isEmpty: true });
    expect(view.result.current.text).toBeUndefined();
  });

  describe('while the prediction is still on its way', () => {
    const startPending = () => {
      useNextMessageSuggestionStore.setState({ suggestions: {} });
      let finish!: () => void;
      vi.mocked(aiChatService.generateJSON).mockReturnValue(
        new Promise((resolve) => {
          finish = () => resolve({ data: { message: 'Open the PR' } } as any);
        }),
      );
      const done = useNextMessageSuggestionStore.getState().request(KEY, {
        messages: [
          { content: 'fix it', role: 'user' },
          { content: 'Fixed', role: 'assistant' },
        ],
        model: 'flash',
        provider: 'lobehub',
        topicId: 'tpc',
        turnId: 'u1',
      });
      return async () => {
        await act(async () => {
          finish();
          await done;
        });
      };
    };

    it('shows it when the user did nothing', async () => {
      const view = setup();
      await startPending()();
      expect(view.result.current.text).toBe('Open the PR');
    });

    it('waits behind what the user is writing, and shows once that is cleared', async () => {
      const view = setup();
      const arrive = startPending();
      view.rerender({ isEmpty: false });
      await arrive();
      expect(useNextMessageSuggestionStore.getState().suggestions[KEY].shownAt).toBeUndefined();

      view.rerender({ isEmpty: true });
      expect(view.result.current.text).toBe('Open the PR');
      expect(useNextMessageSuggestionStore.getState().suggestions[KEY].shownAt).toBeDefined();
    });

    it('never shows it after suggestions are turned off', async () => {
      const view = setup();
      const arrive = startPending();
      env.switchedOn = false;
      view.rerender({ isEmpty: true });
      env.switchedOn = true;
      view.rerender({ isEmpty: true });
      await arrive();
      expect(view.result.current.text).toBeUndefined();
    });
  });

  it('does not count as seen behind a draft', () => {
    setup(false);
    act(() => useNextMessageSuggestionStore.getState().dismiss(KEY, 'sent'));
    expect(aiChatService.recordTracingFeedback).not.toHaveBeenCalled();
  });

  it('hides once a newer message exists', () => {
    env.lastUserId = 'u2';
    const view = setup();
    expect(view.result.current.text).toBeUndefined();
    expect(press(view, key('Tab'))).toBe(false);
  });
});
