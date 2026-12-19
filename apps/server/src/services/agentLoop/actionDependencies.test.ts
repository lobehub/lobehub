import { create } from '@bufbuild/protobuf';
import { describe, expect, it } from 'vitest';

import { ProposalSchema, ReceiptSchema } from '@/server/modules/AgentLoop/proto/action_pb';

import { requireReceipts, validateGroup } from './actionDependencies';
import { encode } from './state';

const proposal = (id: string, dependsOn: string[] = [], attemptId = 'attempt') =>
  create(ProposalSchema, {
    actionId: 'a-' + id,
    dispatchId: 'd-' + id,
    attemptId,
    runNo: 2,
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
