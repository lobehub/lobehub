import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { topicService } from '@/services/topic';
import { useAgentStore } from '@/store/agent';
import { useChatStore } from '@/store/chat';

import { useTopicEngine } from './useTopicEngine';

const ui = vi.hoisted(() => ({ confirm: vi.fn(), error: vi.fn() }));
vi.mock('@lobehub/ui', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  confirmModal: ui.confirm,
  toast: { error: ui.error },
}));
vi.mock('@/store/serverConfig', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useServerConfigStore: (selector: (state: object) => unknown) =>
    selector({ serverConfig: { goAgentGatewayUrl: 'https://go.test' } }),
}));

const onGo = { chatConfig: { newTopicHarness: 'go-v1' } };
const open = (metadata: object, agent: object, chat: object = {}) => {
  useAgentStore.setState({ agentMap: { a: agent } });
  useChatStore.setState({
    activeAgentId: 'a',
    activeGroupId: undefined,
    activeTopicId: 't',
    refreshTopic: vi.fn(async () => {}),
    topicDetailMap: { t: { id: 't', metadata } },
    ...chat,
  } as never);
  return renderHook(() => useTopicEngine('a')).result;
};

describe('useTopicEngine', () => {
  beforeEach(() => vi.clearAllMocks());

  it('names the engine of a topic that runs on the new one, whatever its agent is set to', () => {
    expect(open({ harness: 'go-v1' }, {}).current).toMatchObject({ isNew: true });
  });

  it.each([
    ['the new engine is not offered', {}, {}],
    ['no topic is open', onGo, { activeTopicId: undefined }],
    ['a group is open', onGo, { activeGroupId: 'g' }],
    ['another agent is open', onGo, { activeAgentId: 'b' }],
    [
      'the agent is an external one',
      { ...onGo, agencyConfig: { heterogeneousProvider: { type: 'codex' } } },
      {},
    ],
  ])('says nothing when %s', (_name, agent, chat) => {
    expect(open({}, agent, chat).current).toBeUndefined();
  });

  it('switches after a confirmation, and says why when it cannot', async () => {
    const write = vi.spyOn(topicService, 'updateTopicMetadata');
    const engine = open({}, onGo);
    expect(engine.current).toMatchObject({ isNew: false });
    engine.current!.upgrade();
    expect(write).not.toHaveBeenCalled();
    const { onOk } = ui.confirm.mock.calls[0][0];

    write.mockRejectedValueOnce({
      data: { errorData: { code: 'HarnessChangeRefused', reason: 'paused' } },
    });
    await act(() => onOk());
    expect(ui.error).toHaveBeenCalledWith('actions.newHarnessPaused');

    write.mockResolvedValueOnce(undefined as never);
    await act(() => onOk());
    expect(write).toHaveBeenLastCalledWith('t', { harness: 'go-v1' });
  });
});
