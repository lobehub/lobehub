import { create } from '@bufbuild/protobuf';
import { describe, expect, it } from 'vitest';

import { ProposalSchema, ReceiptSchema } from '@/server/modules/AgentLoop/proto/action_pb';
import { ToolDefinitionSchema } from '@/server/modules/AgentLoop/proto/plan_pb';

import { orderedAfter, requireReceipts, validateGroup } from './actionDependencies';
import { encode } from './state';

const proposal = (id: string, dependsOn: string[] = [], attemptId = 'attempt') =>
  create(ProposalSchema, {
    actionId: 'a-' + id,
    dispatchId: 'd-' + id,
    attemptId,
    iterationNo: 2,
    call: { name: 'tool', id, argumentsJson: '{}', dependsOn },
  });
const a = proposal('first'),
  b = proposal('second', ['first']);
const evidence = (status: string, dispatchId = a.dispatchId, attempt?: string) => ({
  proposal: encode(ProposalSchema, proposal('first', [], attempt)),
  receipt: encode(
    ReceiptSchema,
    create(ReceiptSchema, { dispatchId, actionId: a.actionId, status }),
  ),
  status,
});

describe('registered groups', () => {
  it('accepts distinct calls in causal order with successful receipts', () => {
    expect(() => validateGroup([a, b])).not.toThrow();
    expect(() => requireReceipts(b, [evidence('completed')])).not.toThrow();
  });
  it('rejects cycles, duplicates, missing and cross-attempt edges before registration', () => {
    for (const group of [
      [a, a],
      [b, a],
      [proposal('first', ['first'])],
      [a, proposal('second', ['first', 'first'])],
      [a, proposal('second', ['first'], 'other')],
      [a, { ...b, dispatchId: a.dispatchId }],
    ]) {
      expect(() => validateGroup(group)).toThrow();
    }
  });
  it('requires a matching terminal receipt, including for browser requests', () => {
    for (const rows of [
      [],
      [evidence('pending')],
      [evidence('failed')],
      [evidence('unknown')],
      [evidence('completed', 'other')],
      [evidence('completed', a.dispatchId, 'prior')],
      [{ ...evidence('completed'), receipt: null }],
    ]) {
      expect(() => requireReceipts(b, rows)).toThrow();
    }
  });
});

describe('manifest order', () => {
  const first = proposal('alpha');
  const later = proposal('beta');
  first.call!.argumentsJson = JSON.stringify({ path: ' /workspace/a ' });
  later.call!.index = 1;
  const resource = create(ToolDefinitionSchema, {
    namespace: 'local',
    apiName: 'write',
    serializeBy: 'path',
  });
  const edit = create(ToolDefinitionSchema, {
    namespace: 'local',
    apiName: 'edit',
    serializeBy: 'file_path',
  });
  const ordered = create(ToolDefinitionSchema, {
    ordered: true,
    namespace: 'messages',
    apiName: 'send',
  });

  it('matches resources across APIs, including uncertain keys, but not unrelated resources', () => {
    for (const [key, blocks] of [
      ['/workspace/a', true],
      ['/workspace/b', false],
      ['', true],
      [3, true],
      [undefined, true],
    ] as const) {
      const call = { ...later.call!, argumentsJson: JSON.stringify({ file_path: key }) };
      expect(orderedAfter(edit, { ...later, call }, resource, first)).toBe(blocks);
      expect(orderedAfter(resource, first, edit, { ...later, call })).toBe(false);
      expect(orderedAfter(edit, { ...later, call, target: 'other' }, resource, first)).toBe(false);
      expect(
        orderedAfter({ ...edit, namespace: 'cloud' }, { ...later, call }, resource, first),
      ).toBe(false);
    }
  });

  it('orders all sequential APIs in one response only', () => {
    const todos = { ...ordered, namespace: 'tasks', apiName: 'clear' };
    expect(orderedAfter(todos, later, ordered, first)).toBe(true);
    for (const patch of [{ originTurn: 'other' }, { iterationNo: 3 }, { attemptId: 'other' }]) {
      expect(orderedAfter(todos, { ...later, ...patch }, ordered, first)).toBe(false);
    }
    expect(orderedAfter(todos, later, resource, first)).toBe(false);
  });
});
