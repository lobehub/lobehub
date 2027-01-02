import { describe, expect, it } from 'vitest';

import type { State } from '../../initialState';
import { dataSelectors } from './selectors';

const stateWith = (
  displayMessages: unknown[],
  compressedHistoryPages: Record<string, { messages: unknown[]; nextUntilId?: string }> = {},
): State => ({ compressedHistoryPages, displayMessages }) as unknown as State;

describe('taskCallbackTaskIds', () => {
  it('collects task ids from landed taskCallback messages only', () => {
    const state = stateWith([
      { id: 'm1', role: 'user' },
      {
        id: 'm2',
        metadata: { taskCallback: { identifier: 'T-262', reason: 'done', taskId: 'task-a' } },
        role: 'taskCallback',
      },
      // Same metadata on a non-callback role must not count.
      {
        id: 'm3',
        metadata: { taskCallback: { identifier: 'T-1', reason: 'done', taskId: 'task-x' } },
        role: 'assistant',
      },
      {
        id: 'm4',
        metadata: { taskCallback: { identifier: 'T-263', reason: 'error', taskId: 'task-b' } },
        role: 'taskCallback',
      },
    ]);

    expect(dataSelectors.taskCallbackTaskIds(state)).toEqual(['task-a', 'task-b']);
  });

  it('skips callback messages without a task pointer', () => {
    const state = stateWith([
      { id: 'm1', role: 'taskCallback' },
      { id: 'm2', metadata: {}, role: 'taskCallback' },
    ]);

    expect(dataSelectors.taskCallbackTaskIds(state)).toEqual([]);
  });

  it('returns an empty list when no callbacks landed', () => {
    expect(dataSelectors.taskCallbackTaskIds(stateWith([{ id: 'm1', role: 'user' }]))).toEqual([]);
  });
});

describe('getRowLatestMessageWithoutTools', () => {
  it('resolves a steered row to the final answer of its last turn', () => {
    const state = stateWith([
      { content: 'first draft', id: 'a1', role: 'assistant' },
      { content: 'shorter please', id: 's1', metadata: { steer: true }, role: 'user' },
      {
        children: [
          { content: '', id: 'b1', tools: [{ id: 't1' }] },
          { content: 'final answer', id: 'b2' },
        ],
        id: 'g2',
        role: 'assistantGroup',
      },
    ]);

    expect(dataSelectors.getRowLatestMessageWithoutTools('a1')(state)).toMatchObject({
      content: 'final answer',
      id: 'b2',
    });
  });

  it('uses a plain assistant tail as the row answer', () => {
    const state = stateWith([
      { children: [{ content: 'first', id: 'b1' }], id: 'g1', role: 'assistantGroup' },
      { content: 'go on', id: 's1', metadata: { steer: true }, role: 'user' },
      { content: 'tail answer', id: 'a2', role: 'assistant' },
    ]);

    expect(dataSelectors.getRowLatestMessageWithoutTools('g1')(state)).toMatchObject({
      content: 'tail answer',
      id: 'a2',
    });
  });

  it('keeps the group answer for an unsteered row', () => {
    const state = stateWith([
      { children: [{ content: 'only answer', id: 'b1' }], id: 'g1', role: 'assistantGroup' },
    ]);

    expect(dataSelectors.getRowLatestMessageWithoutTools('g1')(state)).toMatchObject({
      id: 'b1',
    });
  });
});

describe('isRefreshingAt', () => {
  it('matches only the resolved refreshing row', () => {
    const state = { refreshingRowId: 'g2' } as unknown as State;

    expect(dataSelectors.isRefreshingAt('g2')(state)).toBe(true);
    expect(dataSelectors.isRefreshingAt('a1')(state)).toBe(false);
  });

  it('matches nothing once the fetch settled', () => {
    expect(dataSelectors.isRefreshingAt('g2')({} as State)).toBe(false);
  });
});

describe('getBlockMetadata', () => {
  it('resolves metadata of a block nested inside a compressed group', () => {
    const state = stateWith([
      {
        compressedMessages: [
          {
            children: [
              { content: '', id: 'step-1', tools: [] },
              { content: '[]', id: 'step-2', metadata: { isMultimodal: true } },
            ],
            id: 'group-1',
            role: 'assistantGroup',
          },
        ],
        id: 'compressed-1',
        role: 'compressedGroup',
      },
    ]);

    expect(dataSelectors.getBlockMetadata('step-2')(state)).toEqual({ isMultimodal: true });
  });

  it('returns undefined for an unknown block', () => {
    expect(dataSelectors.getBlockMetadata('missing')(stateWith([]))).toBeUndefined();
  });
});

describe('getBlockContent', () => {
  it('resolves compression members paged in on scroll', () => {
    const state = stateWith([{ id: 'compressed-1', role: 'compressedGroup' }], {
      'compressed-1': {
        messages: [
          { content: 'paged answer', id: 'a0', role: 'assistant' },
          {
            children: [{ content: 'paged step', id: 'step-0', tools: [{ id: 'call-0' }] }],
            id: 'group-0',
            role: 'assistantGroup',
          },
        ],
      },
    });

    expect(dataSelectors.getBlockContent('a0')(state)).toBe('paged answer');
    expect(dataSelectors.getBlockContent('step-0')(state)).toBe('paged step');
    expect(dataSelectors.getBlockHasTools('step-0')(state)).toBe(true);
  });
});

describe('rowTailId', () => {
  // A steered row keeps its host id (`g1`) while rendering the continuation (`g2`)
  // underneath it — the row tail is what the user is actually looking at.
  const steeredRow = stateWith([
    { id: 'u1', role: 'user' },
    { id: 'g1', role: 'assistantGroup' },
    { id: 's1', metadata: { steer: true }, role: 'user' },
    { id: 'g2', role: 'assistantGroup' },
    { id: 'u2', role: 'user' },
    { id: 'g3', role: 'assistantGroup' },
  ]);

  it('resolves the host and a steer message to the last continuation of that row', () => {
    expect(dataSelectors.rowTailId('g1')(steeredRow)).toBe('g2');
    expect(dataSelectors.rowTailId('s1')(steeredRow)).toBe('g2');
  });

  it('resolves the row tail and a plain row to themselves', () => {
    expect(dataSelectors.rowTailId('g2')(steeredRow)).toBe('g2');
    expect(dataSelectors.rowTailId('u2')(steeredRow)).toBe('u2');
    expect(dataSelectors.rowTailId('g3')(steeredRow)).toBe('g3');
  });
});

describe('getDisplayMessageById', () => {
  it('finds compression members, both the node slice and paged-in ones', () => {
    const state = stateWith(
      [
        {
          compressedMessages: [{ content: 'newest', id: 'u2', role: 'user' }],
          id: 'group',
          role: 'compressedGroup',
        },
        { id: 'u3', role: 'user' },
      ],
      { group: { messages: [{ content: 'paged', id: 'u1', role: 'user' }] } },
    );

    expect(dataSelectors.getDisplayMessageById('u3')(state)?.id).toBe('u3');
    expect(dataSelectors.getDisplayMessageById('u2')(state)?.content).toBe('newest');
    expect(dataSelectors.getDisplayMessageById('u1')(state)?.content).toBe('paged');
    expect(dataSelectors.getDisplayMessageById('missing')(state)).toBeUndefined();
  });
});

describe('getRowTail', () => {
  it('names the last step of a reply that ends on a tool call, not its first', () => {
    const state = stateWith([
      {
        children: [
          { content: 'Looking', id: 'g1', tools: [{ id: 't1' }] },
          { content: '', id: 'step-2', tools: [{ id: 't2' }] },
        ],
        id: 'g1',
        metadata: { operationId: 'op-1' },
        role: 'assistantGroup',
      },
    ]);

    expect(dataSelectors.getRowTail('g1')(state)).toEqual({
      endsWithTool: true,
      failed: false,
      messageId: 'step-2',
      operationId: 'op-1',
    });
  });

  it('reports a failure on the last step only', () => {
    const group = (children: unknown[]) =>
      stateWith([{ children, id: 'g1', role: 'assistantGroup' }]);
    const failed = { content: 'Partial', error: { type: 'x' }, id: 'step-2' };

    expect(
      dataSelectors.getRowTail('g1')(group([{ content: 'a', id: 'g1' }, failed])),
    ).toMatchObject({ failed: true, messageId: 'step-2' });
    // A step that failed and was then continued is not a failed reply.
    expect(
      dataSelectors.getRowTail('g1')(group([failed, { content: 'Done', id: 'step-3' }])),
    ).toMatchObject({ failed: false, messageId: 'step-3' });
  });

  it('skips the synthetic council block, whose id is no stored message', () => {
    const state = stateWith([
      {
        children: [
          { content: '', id: 'g1', tools: [{ id: 't1' }] },
          { content: '', council: [], id: 'council-g1' },
        ],
        id: 'g1',
        role: 'supervisor',
      },
    ]);

    expect(dataSelectors.getRowTail('g1')(state).messageId).toBe('g1');
  });

  it.each([
    ['op_1798459200000_agt_a_tpc_1_go_0123456789abcdef', undefined],
    ['op-source', 'op-source'],
  ])('names the operation of a copied topic only when it is not a Go one (%s)', (id, named) => {
    const metadata = { copied: true, operationId: id };
    const step = { content: 'Hi', id: 'g1', metadata };
    const state = stateWith([
      { content: 'Hi', id: 'a1', metadata, role: 'assistant' },
      { children: [step], id: 'g1', metadata, role: 'assistantGroup' },
    ]);

    expect(dataSelectors.getRowTail('a1')(state).operationId).toBe(named);
    expect(dataSelectors.getRowTail('g1')(state).operationId).toBe(named);
  });

  it('describes a plain message by itself', () => {
    const state = stateWith([
      { content: 'Hi', id: 'a1', metadata: { operationId: 'op-1' }, role: 'assistant' },
    ]);

    expect(dataSelectors.getRowTail('a1')(state)).toEqual({
      endsWithTool: false,
      failed: false,
      messageId: 'a1',
      operationId: 'op-1',
    });
  });
});

describe('hasOnlySteersBelow', () => {
  const turn = (id: string) => ({ content: '', id, role: 'assistant' });
  const steer = (id: string) => ({ content: id, id, metadata: { steer: true }, role: 'user' });
  const read = (rowId: string, ...messages: unknown[]) =>
    dataSelectors.hasOnlySteersBelow(rowId)(stateWith(messages));

  it('holds for the last turn, once a follow-up sits below it', () => {
    expect(read('a1', turn('a1'))).toBe(false);
    expect(read('a1', turn('a1'), steer('s1'))).toBe(true);
    expect(read('a1', turn('a1'), steer('s1'), steer('s2'))).toBe(true);
    expect(read('a1', turn('a1'), { content: 'hi', id: 'u1', role: 'user' })).toBe(false);
  });

  it('does not hold for an older turn that was steered', () => {
    const later = [{ content: 'hi', id: 'u1', role: 'user' }, turn('a2'), steer('s3')];

    expect(read('a1', turn('a1'), steer('s1'), steer('s2'), turn('b1'), ...later)).toBe(false);
    expect(read('a2', turn('a1'), steer('s1'), turn('b1'), ...later)).toBe(true);
  });

  // The answered follow-up is part of the row, which still works on its reply.
  it('looks below the whole row when a follow-up in it was answered', () => {
    expect(read('a1', turn('a1'), steer('s1'), turn('b1'))).toBe(false);
    expect(read('a1', turn('a1'), steer('s1'), turn('b1'), steer('s2'))).toBe(true);
  });
});
