import { expect, it } from 'vitest';

import type { HostOperation } from './operation';
import { operationState } from './turnState';

const lineageOf = (parentOperationId: string | null, lineage: object) =>
  operationState({
    createdAt: new Date(),
    id: 'op_1798459200000_agt_a_tpc_1_go_0123456789abcdef',
    metadata: { lineage },
    parentOperationId,
    status: 'running',
    userId: 'user',
  } as unknown as HostOperation).origin?.lineage;

// The rounds that repair or verify a result have a parent too, but they are
// runs of their own: they may start sub-agents, and their end is announced.
it('takes a run for a sub-agent only when its starter did', () => {
  expect(
    lineageOf('op_1798459200000_agt_a_tpc_0_go_0123456789abcdef', { isSubAgent: true })?.isSubAgent,
  ).toBe(true);
  expect(lineageOf('op_1798459200000_agt_a_tpc_0_go_0123456789abcdef', {})?.isSubAgent).toBeFalsy();
  expect(lineageOf(null, {})?.isSubAgent).toBeFalsy();
});
