import { beforeEach, describe, expect, it, vi } from 'vitest';

import { aiChatService } from '@/services/aiChat';

import { useNextMessageSuggestionStore } from './index';

vi.mock('@/services/aiChat', () => ({
  aiChatService: { generateJSON: vi.fn(), recordTracingFeedback: vi.fn() },
}));

const KEY = 'main_agt_tpc';
const PARAMS = {
  messages: [
    { content: 'fix it', role: 'user' as const },
    { content: 'Fixed. Open a PR?', role: 'assistant' as const },
  ],
  model: 'flash',
  provider: 'lobehub',
  topicId: 'tpc',
  turnId: 'msg-1',
};

const store = () => useNextMessageSuggestionStore.getState();
const reply = (message: string, tracingId: string | undefined = 'trace-1') =>
  ({ data: { message }, tracingId }) as any;

describe('useNextMessageSuggestionStore', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useNextMessageSuggestionStore.setState({ suggestions: {} });
    vi.mocked(aiChatService.recordTracingFeedback).mockResolvedValue(undefined as any);
  });

  it('stores the prediction for the conversation it was made for', async () => {
    vi.mocked(aiChatService.generateJSON).mockResolvedValue(reply('Yes, open the PR'));

    await store().request(KEY, PARAMS);

    expect(store().suggestions).toEqual({
      [KEY]: { text: 'Yes, open the PR', tracingId: 'trace-1', turnId: 'msg-1' },
    });
    expect(aiChatService.generateJSON).toHaveBeenCalledTimes(1);
    expect(vi.mocked(aiChatService.generateJSON).mock.calls[0][0]).toMatchObject({
      metadata: { topicId: 'tpc', trigger: 'next_message_suggestion' },
      model: 'flash',
      tracing: { scenario: 'next_message_suggestion' },
    });
  });

  it('stays empty when the model is not sure or the call fails', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.mocked(aiChatService.generateJSON).mockResolvedValueOnce(reply(''));
    await store().request(KEY, PARAMS);
    vi.mocked(aiChatService.generateJSON).mockRejectedValueOnce(new Error('quota'));
    await store().request(KEY, PARAMS);

    expect(store().suggestions).toEqual({});
  });

  it('makes no call when there is no reply to react to', async () => {
    await store().request(KEY, { ...PARAMS, messages: PARAMS.messages.slice(0, 1) });
    expect(aiChatService.generateJSON).not.toHaveBeenCalled();
  });

  it('drops a prediction that lands after the user moved on', async () => {
    let finish!: (value: any) => void;
    vi.mocked(aiChatService.generateJSON).mockReturnValue(
      new Promise((resolve) => (finish = resolve)),
    );

    const pending = store().request(KEY, PARAMS);
    store().dismiss(KEY, 'sent');
    const { signal } = vi.mocked(aiChatService.generateJSON).mock.calls[0][1];
    expect(signal.aborted).toBe(true);

    finish(reply('too late'));
    await pending;
    expect(store().suggestions).toEqual({});
  });

  describe('feedback', () => {
    const seed = async () => {
      vi.mocked(aiChatService.generateJSON).mockResolvedValue(reply('Open the PR'));
      await store().request(KEY, PARAMS);
    };

    it.each([
      ['esc', 'negative'],
      ['sent', 'neutral'],
    ] as const)('reports %s as %s', async (reason, signal) => {
      await seed();
      store().markShown(KEY);
      store().dismiss(KEY, reason);
      store().dismiss(KEY, reason);

      expect(aiChatService.recordTracingFeedback).toHaveBeenCalledTimes(1);
      expect(aiChatService.recordTracingFeedback).toHaveBeenCalledWith(
        expect.objectContaining({ signal, source: `next_message_${reason}`, tracingId: 'trace-1' }),
      );
    });

    it('reports typing only when the message goes out, up to the first letter', async () => {
      vi.useFakeTimers();
      try {
        await seed();
        store().markShown(KEY);
        vi.advanceTimersByTime(1000);
        store().markTyped(KEY);
        vi.advanceTimersByTime(5000);
        store().markTyped(KEY);
        expect(aiChatService.recordTracingFeedback).not.toHaveBeenCalled();

        store().dismiss(KEY, 'sent');
        expect(aiChatService.recordTracingFeedback).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({ visibleMs: 1000 }),
            signal: 'neutral',
            source: 'next_message_typing',
          }),
        );
      } finally {
        vi.useRealTimers();
      }
    });

    it('reports taking it as positive and returns the text once', async () => {
      await seed();
      store().markShown(KEY);

      expect(store().accept(KEY)).toBe('Open the PR');
      expect(store().accept(KEY)).toBeUndefined();
      expect(aiChatService.recordTracingFeedback).toHaveBeenCalledTimes(1);
      expect(aiChatService.recordTracingFeedback).toHaveBeenCalledWith(
        expect.objectContaining({ signal: 'positive', source: 'next_message_tab' }),
      );
    });

    it('reports nothing for a prediction nobody saw', async () => {
      await seed();
      store().markTyped(KEY);
      store().dismiss(KEY, 'sent');
      expect(aiChatService.recordTracingFeedback).not.toHaveBeenCalled();
    });
  });
});
