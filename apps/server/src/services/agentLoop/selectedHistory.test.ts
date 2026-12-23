import { describe, expect, it } from 'vitest';

import type { PlanTurn } from './plan';
import { historicalToolIds, selectedHistory } from './toolActivation';

const toolRow = (identifier: string) => ({
  plugin: { apiName: 'activateTools', identifier: 'lobe-activator' },
  pluginState: { activatedTools: [{ identifier }] },
});
const turn = {
  priorHeadId: 'answer',
  priorMessages: [
    {
      compressedMessages: [{ id: 'summarized', role: 'tool', ...toolRow('from-summary') }],
      id: 'mg',
      role: 'compressedGroup',
    },
    { id: 'sibling', parentId: 'summarized', role: 'tool', ...toolRow('from-sibling') },
    { id: 'question', parentId: 'summarized', role: 'user' },
    { id: 'answer', parentId: 'question', role: 'assistant' },
  ],
  topicId: 'topic',
} as unknown as PlanTurn;

describe('the selected history of a compressed topic', () => {
  it('keeps the summary group that stands for the messages no longer loaded', () => {
    expect(selectedHistory(turn).priorMessages?.map((row) => row.id)).toEqual([
      'mg',
      'question',
      'answer',
    ]);
  });
  it('restores a tool activated before the compression', async () => {
    const scope = { db: undefined as never, userId: 'user', workspaceId: undefined };
    expect(await historicalToolIds(scope, selectedHistory(turn))).toEqual(['from-summary']);
  });
});
