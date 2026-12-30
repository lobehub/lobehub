import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useChatStore } from '@/store/chat';

import { useSwitchTopicEngine } from './useSwitchTopicEngine';

const ui = vi.hoisted(() => ({
  confirm: vi.fn(),
  toast: { error: vi.fn(), info: vi.fn(), success: vi.fn() },
}));
const server = vi.hoisted(() => ({ config: {} }));
vi.mock('@lobehub/ui', () => ({ confirmModal: ui.confirm, toast: ui.toast }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/helpers/gatewayMode', () => ({ getGatewayServerConfig: () => server.config }));
vi.mock('./state', () => ({ topicEngineStates: { revalidate: vi.fn() } }));

const store = { stopTopicRounds: vi.fn(async () => {}), switchTopicEngine: vi.fn() };
const switchTo = async (engine: 'go-v1' | 'legacy', state: object = {}) => {
  store.switchTopicEngine.mockResolvedValueOnce({ paused: false, waitingFor: [], ...state });
  await renderHook(() => useSwitchTopicEngine()).result.current('t', engine);
};

beforeEach(() => {
  vi.clearAllMocks();
  server.config = { goAgentGatewayUrl: 'https://go.example' };
  vi.spyOn(useChatStore, 'getState').mockReturnValue(store as never);
});

describe('useSwitchTopicEngine', () => {
  it('switches both ways without asking first', async () => {
    await switchTo('go-v1');
    await switchTo('legacy');
    expect(store.switchTopicEngine.mock.calls).toEqual([
      ['t', 'go-v1'],
      ['t', 'legacy'],
    ]);
    expect(ui.toast.success.mock.calls).toEqual([
      ['engine.switchedToNew'],
      ['engine.switchedToPrevious'],
    ]);
    expect(ui.confirm).not.toHaveBeenCalled();
  });

  it('offers to stop the round the topic waits for, and stops nothing by itself', async () => {
    await switchTo('legacy', { waitingFor: ['op'] });
    expect(store.stopTopicRounds).not.toHaveBeenCalled();
    const [{ content, onOk }] = ui.confirm.mock.calls[0];
    expect(content).toBe('engine.waitingForNew');
    await onOk();
    expect(store.stopTopicRounds).toHaveBeenCalledWith('t', ['op']);
    store.stopTopicRounds.mockRejectedValueOnce(new Error('unreachable'));
    await onOk();
    expect(ui.toast.error).toHaveBeenCalledWith('engine.stopFailed');
  });

  it('says when the new engine cannot take the topic yet', async () => {
    await switchTo('go-v1', { paused: true });
    expect(ui.toast.info).toHaveBeenLastCalledWith('engine.paused');
    // Going back is not held up by it.
    await switchTo('legacy', { paused: true });
    expect(ui.toast.success).toHaveBeenCalledWith('engine.switchedToPrevious');
    server.config = {};
    await switchTo('go-v1');
    expect(ui.toast.info).toHaveBeenLastCalledWith('engine.notDeployed');
  });

  it('says when it could not be saved', async () => {
    store.switchTopicEngine.mockRejectedValueOnce(new Error('refused'));
    await renderHook(() => useSwitchTopicEngine()).result.current('t', 'legacy');
    expect(ui.toast.error).toHaveBeenCalledWith('operationFailed');
  });
});
