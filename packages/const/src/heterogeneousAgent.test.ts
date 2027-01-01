import { describe, expect, it } from 'vitest';

import {
  HETEROGENEOUS_AGENT_MODEL_IDS,
  isHeterogeneousAgentModelId,
  runsExternalAgent,
} from './heterogeneousAgent';

describe('isHeterogeneousAgentModelId', () => {
  it.each([...HETEROGENEOUS_AGENT_MODEL_IDS])('recognizes legacy model id %s', (model) => {
    expect(isHeterogeneousAgentModelId(model)).toBe(true);
  });

  it.each(['kimi-code', 'qoder'] as const)(
    'includes %s so its bare model routes as a heterogeneous agent',
    (model) => {
      expect(isHeterogeneousAgentModelId(model)).toBe(true);
    },
  );

  it('includes cursor so bare model: "cursor" routes as a heterogeneous agent', () => {
    expect(isHeterogeneousAgentModelId('cursor')).toBe(true);
  });

  it('rejects normal cloud model ids and empty values', () => {
    expect(isHeterogeneousAgentModelId('gpt-4o')).toBe(false);
    expect(isHeterogeneousAgentModelId('')).toBe(false);
    expect(isHeterogeneousAgentModelId(null)).toBe(false);
    expect(isHeterogeneousAgentModelId(undefined)).toBe(false);
  });
});

describe('runsExternalAgent', () => {
  it.each([
    [{ agencyConfig: { heterogeneousProvider: { type: 'claude-code' } } }, true],
    // A provider wins over an ordinary model, and a bare legacy model id is enough.
    [{ agencyConfig: { heterogeneousProvider: { type: 'dsh' } }, model: 'gpt-5' }, true],
    [{ model: 'codex' }, true],
    [{ agencyConfig: {}, model: 'gpt-5' }, false],
    [{ agencyConfig: { heterogeneousProvider: null }, model: null }, false],
    [undefined, false],
  ])('%j -> %s', (agent, expected) => {
    expect(runsExternalAgent(agent)).toBe(expected);
  });
});
