import { expect, it, vi } from 'vitest';

import { messageService } from '@/services/message';
import type { ChatStore } from '@/store/chat/store';

import { PluginPublicApiActionImpl } from './publicApi';

vi.mock('@/services/message', () => ({ messageService: { assertToolDispatch: vi.fn() } }));
it('blocks a persisted gateway call before either executor when access was revoked', async () => {
  vi.mocked(messageService.assertToolDispatch).mockRejectedValue(new Error('tool access revoked'));
  const invokeMCPTypePlugin = vi.fn();
  const invokeBuiltinTool = vi.fn();
  const store = {
    dbMessagesMap: { topic: [{ id: 'tool1', agentId: 'agent', topicId: 'topic' }] },
    invokeMCPTypePlugin,
    invokeBuiltinTool,
  } as unknown as ChatStore;
  const actions = new PluginPublicApiActionImpl(vi.fn(), () => store);
  await expect(
    actions.internal_invokeDifferentTypePlugin('tool1', {
      id: 'call1',
      identifier: 'tool',
      apiName: 'run',
      arguments: '{}',
      type: 'builtin',
    }),
  ).rejects.toThrow('tool access revoked');
  expect(invokeMCPTypePlugin).not.toHaveBeenCalled();
  expect(invokeBuiltinTool).not.toHaveBeenCalled();
});

it('rejects a call whose arguments were cut off, without running any executor', async () => {
  vi.mocked(messageService.assertToolDispatch).mockResolvedValue(undefined as any);
  const invokeMCPTypePlugin = vi.fn();
  const invokeBuiltinTool = vi.fn();
  const optimisticUpdateToolMessage = vi.fn();
  const store = {
    dbMessagesMap: { topic: [{ id: 'tool1', agentId: 'agent', topicId: 'topic' }] },
    invokeBuiltinTool,
    invokeMCPTypePlugin,
    optimisticUpdateToolMessage,
  } as unknown as ChatStore;
  const actions = new PluginPublicApiActionImpl(vi.fn(), () => store);

  const result = await actions.internal_invokeDifferentTypePlugin('tool1', {
    apiName: 'modifyNodes',
    arguments: '{"id":"doc","operations":[{"action":"modify","litexml":"<span id=\\"a\\">long',
    id: 'call1',
    identifier: 'lobe-agent-documents',
    type: 'builtin',
  });

  expect(result).toMatchObject({ error: { type: 'TRUNCATED_ARGUMENTS' }, success: false });
  expect(result.content).toContain('the tool was not invoked');
  expect(invokeBuiltinTool).not.toHaveBeenCalled();
  expect(invokeMCPTypePlugin).not.toHaveBeenCalled();
  expect(optimisticUpdateToolMessage).toHaveBeenCalledWith('tool1', {
    content: result.content,
    pluginError: result.error,
  });
});
