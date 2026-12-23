import { describe, expect, it } from 'vitest';

import { isLegacyTraceId, legacyTraceId, legacyTraceOperation } from './legacyId';

const id = `op_go_${'e'.repeat(32)}`;
const scope = { userId: 'user-1', workspaceId: 'workspace-1' };
const operation = { agentId: 'agt_a', id, topicId: 'tpc_b' };

describe('the names old clients know a trace by', () => {
  const listed = legacyTraceId(scope, operation, 'tpc_b', 1000)!;

  it('changes with the progress, because old clients keep a file for each name', () => {
    expect(listed).toMatch(/^op_go_e{32}_agt_a_tpc_b_v1000_[\da-f]{24}$/);
    expect(legacyTraceId(scope, operation, 'tpc_b', 1001)).not.toBe(listed);
    expect(legacyTraceOperation(listed)).toBe(id);
    expect(legacyTraceOperation(id)).toBeUndefined();
  });

  it('is accepted later than it was listed, but only from the same viewer', () => {
    expect(isLegacyTraceId(listed, scope, operation)).toBe(true);
    for (const other of [{ ...scope, userId: 'user-2' }, { userId: 'user-1' }])
      expect(isLegacyTraceId(listed, other, operation)).toBe(false);
    for (const bad of [
      listed.replace('_v1000', ''),
      listed.replace('_v1000', '_v0'),
      listed.replace('_v1000', '_v01000'),
      listed.replace('agt_a', 'agt_b'),
      listed.replace('tpc_b', 'tpc_c'),
      id,
    ])
      expect(isLegacyTraceId(bad, scope, operation)).toBe(false);
  });

  it('is left out when old clients could not use it', () => {
    expect(legacyTraceId(scope, { ...operation, agentId: null }, 'tpc_b', 1)).toBeUndefined();
    expect(legacyTraceId(scope, operation, null, 1)).toBeUndefined();
    expect(legacyTraceId(scope, operation, `tpc_${'x'.repeat(250)}`, 1)).toBeUndefined();
  });
});
