import type { ContextReplaySnapshot, UIChatMessage } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import { MessagesEngine } from './MessagesEngine';
import type { MessagesEngineParams } from './types';

const user = (id: string): UIChatMessage => ({ id, content: id, role: 'user' }) as UIChatMessage;
const assistant = (id: string, snapshot?: ContextReplaySnapshot) =>
  ({
    id,
    content: `answer ${id}`,
    role: 'assistant',
    metadata: { contextReplay: snapshot },
  }) as UIChatMessage;
const run = (overrides: Partial<MessagesEngineParams> = {}) =>
  new MessagesEngine({
    contextReplay: { invocationId: 'a3' },
    enableSystemDate: false,
    messages: [user('u1'), assistant('a1'), user('u2'), assistant('a2'), user('u3')],
    model: 'gpt-4',
    provider: 'openai',
    systemRole: 'role',
    ...overrides,
  }).process();

describe('context replay history report', () => {
  it('reports the full history when nothing was dropped', async () => {
    const result = await run();
    expect(result.metadata.contextReplayHistory).toEqual({
      boundaryApplied: false,
      droppedUserMessages: 0,
      historyAfter: 5,
      historyBefore: 5,
      invalidatedSnapshots: 0,
      reasons: [],
      reset: false,
      revokedSources: [],
    });
  });

  it('reports a reset caused by a mounted file that resolves to no id', async () => {
    const result = await run({
      contextReplay: {
        invocationId: 'a3',
        validateSources: async (ids) => ids.filter((id) => id === 'file:'),
      },
      knowledge: { fileContents: [{ content: 'x', fileId: '', filename: 'index.html' }] },
    });
    expect(result.metadata.contextReplayHistory).toMatchObject({
      droppedUserMessages: 2,
      historyAfter: 1,
      historyBefore: 5,
      reasons: ['revoked_source'],
      reset: true,
      revokedSources: ['file:'],
    });
  });

  it('reports history cut by an earlier reset boundary without a new reset', async () => {
    const first = await run({ messages: [user('u1')] });
    const snapshot = {
      ...first.metadata.contextReplaySnapshot!,
      historyStartId: 'u3',
      invocationId: 'a3',
    };
    const result = await run({
      contextReplay: { invocationId: 'a4' },
      messages: [
        user('u1'),
        assistant('a1'),
        user('u2'),
        assistant('a2'),
        user('u3'),
        assistant('a3', snapshot),
        user('u4'),
      ],
    });
    expect(result.metadata.contextReplayHistory).toMatchObject({
      boundaryApplied: true,
      droppedUserMessages: 2,
      historyAfter: 3,
      historyBefore: 7,
      reset: false,
    });
  });

  it('counts invalidated snapshots as the reason for a reset', async () => {
    const first = await run({ messages: [user('u1')] });
    const invalidated = {
      ...first.metadata.contextReplaySnapshot!,
      changes: [],
      invalidated: true,
      invocationId: 'a1',
      sourceIds: [],
    };
    const result = await run({
      messages: [user('u1'), assistant('a1', invalidated), user('u2')],
    });
    expect(result.metadata.contextReplayHistory).toMatchObject({
      historyAfter: 1,
      historyBefore: 3,
      invalidatedSnapshots: 1,
      reasons: ['invalidated_snapshot'],
      reset: true,
    });
  });
});
