import { describe, expect, it } from 'vitest';

import {
  EXTERNAL_AGENT_CONFIGS,
  LocalExecutionHeterogeneousAgentTypeSchema,
} from './agent/heterogeneousAgent';
import { CHANNEL_RUNTIMES } from './channel';

describe('CHANNEL_RUNTIMES', () => {
  it('seats native execution, every local runtime and every external agent', () => {
    expect(CHANNEL_RUNTIMES).toContain('native');
    for (const type of LocalExecutionHeterogeneousAgentTypeSchema.options)
      expect(CHANNEL_RUNTIMES).toContain(type);
    for (const { type } of EXTERNAL_AGENT_CONFIGS) expect(CHANNEL_RUNTIMES).toContain(type);
  });

  it('lists each runtime once', () => {
    expect(new Set(CHANNEL_RUNTIMES).size).toBe(CHANNEL_RUNTIMES.length);
  });
});
