import { classifyToolInterventionPresentation, type UIChatMessage } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import {
  canApproveInterventionBatch,
  getInterventionBatch,
  getPendingInterventions,
  mergePendingInterventions,
} from './pendingInterventions';

const toolMessage = (
  id: string,
  toolCallId: string,
  parentId?: string,
  identity?: { batchId?: string; operationId?: string },
): UIChatMessage =>
  ({
    id,
    parentId,
    plugin: {
      apiName: 'createPlan',
      arguments: '{}',
      id: toolCallId,
      identifier: 'lobe-agent',
      type: 'builtin',
    },
    pluginIntervention: { ...identity, status: 'pending' },
    role: 'tool',
    tool_call_id: toolCallId,
  }) as any;

const assistantGroup = (id: string, toolCallIds: string[]): UIChatMessage =>
  ({
    children: [
      {
        tools: toolCallIds.map((toolCallId) => ({
          apiName: 'createPlan',
          arguments: '{}',
          id: toolCallId,
          identifier: 'lobe-agent',
          intervention: { status: 'pending' },
          result_msg_id: `msg-${toolCallId}`,
          type: 'builtin',
        })),
      },
    ],
    id,
    role: 'assistantGroup',
  }) as any;

describe('getPendingInterventions', () => {
  it('records the owning assistant for a standalone tool row', () => {
    const [pending] = getPendingInterventions([toolMessage('msg-1', 'call-1', 'assistant-1')]);

    // Without an owner, a bulk action cannot tell this call apart from one that
    // belongs to a different turn.
    expect(pending.assistantGroupId).toBe('assistant-1');
  });

  it('lists the requests of Go turns like any other', () => {
    const standalone = toolMessage('msg-1', 'call-1', 'assistant-1');
    const folded = assistantGroup('assistant-2', ['call-2']);
    for (const intervention of [
      standalone.pluginIntervention!,
      folded.children![0].tools![0].intervention!,
    ])
      Object.assign(intervention, {
        batchId: 'turn:1',
        engine: 'go-v1',
        operationId: 'op_1798459200000_agt_a_tpc_1_go_0123456789abcdef',
      });

    expect(getPendingInterventions([standalone, folded])).toEqual([
      expect.objectContaining({
        batchId: 'turn:1',
        operationId: 'op_1798459200000_agt_a_tpc_1_go_0123456789abcdef',
        toolCallId: 'call-1',
      }),
      expect.objectContaining({
        batchId: 'turn:1',
        operationId: 'op_1798459200000_agt_a_tpc_1_go_0123456789abcdef',
        toolCallId: 'call-2',
      }),
    ]);
  });

  it('drops a standalone card whose turn the platform abandoned', () => {
    const abandoned = {
      error: {
        message: 'Operation abandoned: inactivity_watchdog',
        type: 'OperationInactivityTimeout',
      },
      id: 'assistant-1',
      role: 'assistant',
    } as any;

    // Nobody is left to receive the answer, and a pending card hides the input.
    expect(
      getPendingInterventions([abandoned, toolMessage('msg-1', 'call-1', 'assistant-1')]),
    ).toEqual([]);
  });

  it('keeps a standalone card whose turn failed for another reason', () => {
    const failed = {
      error: { type: 'ProviderBizError' },
      id: 'assistant-1',
      role: 'assistant',
    } as any;

    expect(
      getPendingInterventions([failed, toolMessage('msg-1', 'call-1', 'assistant-1')]),
    ).toHaveLength(1);
  });

  it('records the owning assistant for a folded assistantGroup', () => {
    const pending = getPendingInterventions([assistantGroup('assistant-1', ['call-1', 'call-2'])]);

    expect(pending.map((p) => p.assistantGroupId)).toEqual(['assistant-1', 'assistant-1']);
  });

  it('spans the whole conversation, including an abandoned approval from an earlier turn', () => {
    const pending = getPendingInterventions([
      toolMessage('msg-stale', 'call-stale', 'assistant-old'),
      assistantGroup('assistant-new', ['call-1', 'call-2']),
    ]);

    // This is exactly why length alone must never gate a bulk approval.
    expect(pending).toHaveLength(3);
  });
});

describe('getInterventionBatch', () => {
  it('keeps only the calls emitted by the active card’s own assistant turn', () => {
    const pending = getPendingInterventions([
      toolMessage('msg-stale', 'call-stale', 'assistant-old'),
      assistantGroup('assistant-new', ['call-1', 'call-2']),
    ]);
    const active = pending.find((p) => p.toolCallId === 'call-1')!;

    const batch = getInterventionBatch(pending, active);

    // Approving across turns would resolve `call-stale` under this turn's
    // assistant anchor and continue the model once with unrelated results.
    expect(batch.map((b) => b.toolCallId)).toEqual(['call-1', 'call-2']);
  });

  it('treats an entry with no resolvable owner as its own batch', () => {
    const pending = getPendingInterventions([
      toolMessage('msg-1', 'call-1'),
      toolMessage('msg-2', 'call-2'),
    ]);
    const active = pending.find((p) => p.toolCallId === 'call-1')!;

    // Both have `assistantGroupId === undefined`; grouping by that value would
    // fold two unrelated calls into one pseudo-batch.
    expect(getInterventionBatch(pending, active).map((b) => b.toolCallId)).toEqual(['call-1']);
  });

  it('separates two durable batches that share the same assistant parent', () => {
    const pending = getPendingInterventions([
      toolMessage('msg-a1', 'call-a1', 'assistant-1', {
        batchId: 'batch-a',
        operationId: 'operation-a',
      }),
      toolMessage('msg-a2', 'call-a2', 'assistant-1', {
        batchId: 'batch-a',
        operationId: 'operation-a',
      }),
      toolMessage('msg-b1', 'call-b1', 'assistant-1', {
        batchId: 'batch-b',
        operationId: 'operation-b',
      }),
    ]);

    expect(getInterventionBatch(pending, pending[0]).map((item) => item.toolCallId)).toEqual([
      'call-a1',
      'call-a2',
    ]);
  });

  it('never mixes a legacy card with a durable sibling under the same parent', () => {
    const pending = getPendingInterventions([
      toolMessage('msg-legacy', 'call-legacy', 'assistant-1'),
      toolMessage('msg-durable', 'call-durable', 'assistant-1', {
        batchId: 'batch-a',
        operationId: 'operation-a',
      }),
    ]);

    expect(getInterventionBatch(pending, pending[0]).map((item) => item.toolCallId)).toEqual([
      'call-legacy',
    ]);
  });

  it('returns nothing when there is no active card', () => {
    expect(getInterventionBatch([], undefined)).toEqual([]);
  });
});

describe('canApproveInterventionBatch', () => {
  const pending = (identifier: string, apiName: string, index: number) =>
    ({
      apiName,
      assistantGroupId: 'assistant-1',
      identifier,
      intervention: { status: 'pending' },
      requestArgs: '{}',
      toolCallId: `call-${index}`,
      toolMessageId: `message-${index}`,
    }) as any;

  it('refuses a batch holding a card with edited arguments', () => {
    const batch = [pending('lobe-agent', 'createPlan', 1), pending('filesystem', 'writeFile', 2)];
    expect(canApproveInterventionBatch(batch, { 'message-2': { path: 'edited' } })).toBe(false);
    expect(canApproveInterventionBatch(batch, { 'message-9': { path: 'edited' } })).toBe(true);
  });

  it('allows a multi-item batch only when every member is binary', () => {
    expect(
      canApproveInterventionBatch([
        pending('lobe-agent', 'createPlan', 1),
        pending('filesystem', 'writeFile', 2),
      ]),
    ).toBe(true);
  });

  it.each([
    [
      'question',
      [
        pending('lobe-user-interaction', 'askUserQuestion', 1),
        pending('lobe-user-interaction', 'askUserQuestion', 2),
      ],
    ],
    ['heterogeneous', [pending('claude-code', 'permission', 1), pending('qoder', 'plan', 2)]],
    [
      'cursor mixed provider form',
      [pending('filesystem', 'writeFile', 1), pending('cursor', 'requestPermission', 2)],
    ],
    [
      'mixed',
      [
        pending('filesystem', 'writeFile', 1),
        pending('lobe-user-interaction', 'askUserQuestion', 2),
      ],
    ],
  ])('rejects a %s batch', (_name, members) => {
    expect(canApproveInterventionBatch(members as any)).toBe(false);
  });

  it('never bulk-approves the secure credential form, which must save before approving', () => {
    expect(
      canApproveInterventionBatch([
        pending('lobe-creds', 'requestCredsInput', 1),
        pending('filesystem', 'writeFile', 2),
      ]),
    ).toBe(false);
  });

  it('does not render a bulk action for a single binary card', () => {
    expect(canApproveInterventionBatch([pending('filesystem', 'writeFile', 1)])).toBe(false);
  });

  it('rejects bulk approval when durable identity is partial or mixed', () => {
    const first = pending('filesystem', 'writeFile', 1);
    const second = pending('filesystem', 'writeFile', 2);
    first.operationId = 'operation-a';
    first.batchId = 'batch-a';
    second.operationId = 'operation-b';
    second.batchId = 'batch-b';
    expect(canApproveInterventionBatch([first, second])).toBe(false);

    second.operationId = undefined;
    second.batchId = undefined;
    expect(canApproveInterventionBatch([first, second])).toBe(false);
  });

  it('classifies Cursor AskUser as a question and other ACP approval surfaces as custom forms', () => {
    expect(classifyToolInterventionPresentation('cursor', 'askUserQuestion')).toEqual({
      interactionKind: 'question',
      surface: 'form',
    });
    expect(classifyToolInterventionPresentation('cursor', 'requestPermission')).toEqual({
      interactionKind: 'custom',
      surface: 'form',
    });
  });

  describe('a question whose producer stopped waiting', () => {
    const HOUR = 60 * 60 * 1000;

    const askUserToolRow = (deadline: number): UIChatMessage =>
      ({
        id: 'tool-expired',
        parentId: 'assistant-1',
        plugin: {
          apiName: 'askUserQuestion',
          arguments: '{}',
          id: 'call-expired',
          identifier: 'claude-code',
          type: 'builtin',
        },
        pluginIntervention: { status: 'pending' },
        pluginState: { heterogeneousIntervention: { deadline } },
        role: 'tool',
        tool_call_id: 'call-expired',
      }) as any;

    const askUserGroup = (deadline: number): UIChatMessage =>
      ({
        children: [
          {
            tools: [
              {
                apiName: 'askUserQuestion',
                arguments: '{}',
                id: 'call-expired',
                identifier: 'claude-code',
                intervention: { status: 'pending' },
                result: {
                  content: '',
                  id: 'tool-expired',
                  state: { heterogeneousIntervention: { deadline } },
                },
                result_msg_id: 'tool-expired',
                type: 'builtin',
              },
            ],
          },
        ],
        id: 'assistant-1',
        role: 'assistantGroup',
      }) as any;

    it('is no longer offered as an answerable card — standalone tool row', () => {
      // Past the producer's deadline its bridge has deleted the pending entry
      // and its long-poll has stopped listening. Offering the card would ask the
      // user to answer into a void.
      expect(getPendingInterventions([askUserToolRow(Date.now() - HOUR)])).toHaveLength(0);
      expect(getPendingInterventions([askUserToolRow(Date.now() + HOUR)])).toHaveLength(1);
    });

    it('is no longer offered as an answerable card — folded tool entry', () => {
      expect(getPendingInterventions([askUserGroup(Date.now() - HOUR)])).toHaveLength(0);
      expect(getPendingInterventions([askUserGroup(Date.now() + HOUR)])).toHaveLength(1);
    });

    it('carries the producer deadline so consumers can expire the card live', () => {
      const deadline = Date.now() + HOUR;
      expect(getPendingInterventions([askUserToolRow(deadline)])[0].deadline).toBe(deadline);
      expect(getPendingInterventions([askUserGroup(deadline)])[0].deadline).toBe(deadline);
    });

    it('keeps a card whose producer never stamped a deadline', () => {
      // Without the producer's clock we cannot claim it gave up.
      const noDeadline = askUserToolRow(0);
      delete (noDeadline as any).pluginState;
      expect(getPendingInterventions([noDeadline])).toHaveLength(1);
    });
  });
});

it('keeps another assistant intervention when a provider reuses the MCP call id', () => {
  const selected = getPendingInterventions([
    toolMessage('old-row', 'call_1', 'assistant-one'),
    toolMessage('mcp-row', 'call_1', 'assistant-two'),
  ]);
  const mcp = [{ ...selected[1], batchId: 'mcp-batch' }];
  expect(mergePendingInterventions(selected, mcp).map((item) => item.toolMessageId)).toEqual([
    'old-row',
    'mcp-row',
  ]);
});
