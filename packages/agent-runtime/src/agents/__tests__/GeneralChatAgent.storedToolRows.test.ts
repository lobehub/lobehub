import { describe, expect, it } from 'vitest';

import type { AgentRuntimeContext, AgentState } from '../../types';
import { GeneralChatAgent } from '../GeneralChatAgent';

// What the message query returns: the call id sits beside `plugin`, not in it.
const pendingRow = {
  content: '',
  id: 'tool-b',
  parentId: 'assistant',
  plugin: { apiName: 'write', arguments: '{}', identifier: 'fs', type: 'builtin' },
  pluginIntervention: { batchId: 'batch', operationId: 'parked-op', status: 'pending' },
  role: 'tool',
  tool_call_id: 'call-b',
};
const call = { ...pendingRow.plugin, id: 'call-b' };

const run = (status: AgentState['status']) =>
  new GeneralChatAgent({
    agentConfig: { maxSteps: 10 },
    modelRuntimeConfig: { model: 'model', provider: 'provider' },
    operationId: 'op',
  }).runner(
    {
      payload: { parentMessageId: 'tool-a' },
      phase: 'tool_result',
      session: { messageCount: 2, sessionId: 'op', status, stepCount: 1 },
    } as AgentRuntimeContext,
    {
      messages: [
        { content: '', id: 'assistant', role: 'assistant', tools: [{ id: 'call-a' }, call] },
        pendingRow,
      ],
      operationId: 'op',
      status,
      stepCount: 1,
    } as unknown as AgentState,
  );

describe('GeneralChatAgent on stored tool rows', () => {
  it('re-parks a pending sibling under its call id', async () => {
    expect(await run('running')).toMatchObject({
      pendingToolsCalling: [call],
      supersedes: { toolCallIds: ['call-b'] },
      type: 'request_human_approve',
    });
  });

  it('aborts a pending sibling on its own row', async () => {
    expect(await run('interrupted')).toMatchObject({
      payload: { existingToolMessageIds: { 'call-b': 'tool-b' }, toolsCalling: [call] },
      type: 'resolve_aborted_tools',
    });
  });
});
