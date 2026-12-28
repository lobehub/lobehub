import { describe, expect, it } from 'vitest';

import { cases, pattern } from './cases.json';
import { GO_OPERATION_PATTERN, goOperationId, isGoOperation } from './index';

describe('the engine of an operation ID', () => {
  it('shares its expression with the other languages', () => {
    expect(GO_OPERATION_PATTERN).toBe(pattern);
  });

  it.each(cases)('$go: $note', ({ go, id }) => {
    expect(isGoOperation(id)).toBe(go);
  });

  it('takes a missing ID', () => {
    expect(isGoOperation(undefined)).toBe(false);
    expect(isGoOperation(null)).toBe(false);
  });
});

describe('goOperationId', () => {
  const parts = {
    agentId: 'agt_6OfrfD6sRP2x',
    at: 1_798_459_200_000,
    digest: '3e73d6f8d0a4be63907da3a5c00312a1',
    topicId: 'tpc_lMs3V4bpXa5x',
  };

  it('writes the form of the previous engine with a mark', () => {
    expect(goOperationId(parts)).toBe(cases[0].id);
  });

  it('refuses what would not be recognized', () => {
    expect(() => goOperationId({ ...parts, digest: '9fRnPApi' })).toThrow();
    expect(() => goOperationId({ ...parts, topicId: 'tpc a' })).toThrow();
  });
});
