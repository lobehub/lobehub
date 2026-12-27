import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useNextMessageSuggestionStore } from '@/store/nextMessageSuggestion';

import { useNextMessageSuggestion } from './useNextMessageSuggestion';

const env = vi.hoisted(() => ({
  available: true,
  chat: { dbMessagesMap: {}, queuedMessages: {} } as Record<string, any>,
  config: { enabled: true, model: 'flash', provider: 'lobehub' } as Record<string, any>,
  draft: undefined as unknown,
}));

vi.mock('@/hooks/useNextMessageSuggestionAvailable', () => ({
  useNextMessageSuggestionAvailable: () => env.available,
}));
vi.mock('@/features/ChatInput/draftStorage', () => ({ getDraft: () => env.draft }));
vi.mock('@/store/chat', () => ({ useChatStore: { getState: () => env.chat } }));
vi.mock('@/store/user', () => ({ useUserStore: (selector: any) => selector({}) }));
vi.mock('@/store/user/selectors', () => ({
  systemAgentSelectors: { nextMessageSuggestion: () => env.config },
}));
vi.mock('../ChatInput/utils', () => ({ toChatInputMessages: (messages: unknown) => messages }));
vi.mock('@/services/aiChat', () => ({ aiChatService: {} }));

const KEY = 'main_agt_tpc';
const PARAMS = { agentId: 'agt', conversationKey: KEY, topicId: 'tpc' };

const setup = (params: Partial<Parameters<typeof useNextMessageSuggestion>[0]> = {}) =>
  renderHook(() => useNextMessageSuggestion({ ...PARAMS, ...params })).result.current;

describe('useNextMessageSuggestion', () => {
  const request = vi.fn();
  const dismiss = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    useNextMessageSuggestionStore.setState({ dismiss, request });
    env.available = true;
    env.config = { enabled: true, model: 'flash', provider: 'lobehub' };
    env.draft = undefined;
    env.chat = {
      dbMessagesMap: {
        [KEY]: [
          { content: 'fix it', id: 'u1', role: 'user' },
          { content: 'Fixed', id: 'a1', role: 'assistant' },
        ],
      },
      queuedMessages: {},
    };
  });

  it('predicts once a reply finishes, tied to the message it answered', async () => {
    await setup().onAssistantTurnSettled?.('a1', { reason: 'completed' });

    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith(
      KEY,
      expect.objectContaining({ model: 'flash', topicId: 'tpc', turnId: 'u1' }),
    );
  });

  it('adds nothing to the conversation when it is off anywhere', () => {
    env.available = false;
    expect(setup()).toEqual({});
    env.available = true;

    env.config = { ...env.config, enabled: false };
    expect(setup()).toEqual({});
    env.config = { ...env.config, enabled: true };

    expect(setup({ enabled: false })).toEqual({});
    expect(setup({ topicId: undefined })).toEqual({});
  });

  it('does not spend a call when the guess would be of no use', async () => {
    await setup().onAssistantTurnSettled?.('a1', { reason: 'stopped' });

    env.draft = { root: {} };
    await setup().onAssistantTurnSettled?.('a1', { reason: 'completed' });
    env.draft = undefined;

    env.chat.queuedMessages = { [KEY]: [{ id: 'q1' }] };
    await setup().onAssistantTurnSettled?.('a1', { reason: 'completed' });
    env.chat.queuedMessages = {};

    env.chat.dbMessagesMap[KEY][1].error = { type: 'ProviderBizError' };
    await setup().onAssistantTurnSettled?.('a1', { reason: 'completed' });

    expect(request).not.toHaveBeenCalled();
  });

  it('drops the suggestion when the conversation moves on', async () => {
    const hooks = setup();
    await hooks.onBeforeSendMessage?.({} as any);
    await hooks.onBeforeRegenerate?.('a1');
    await hooks.onBeforeContinue?.('a1');

    expect(dismiss.mock.calls).toEqual([
      [KEY, 'sent'],
      [KEY, 'sent'],
      [KEY, 'sent'],
    ]);
  });
});
