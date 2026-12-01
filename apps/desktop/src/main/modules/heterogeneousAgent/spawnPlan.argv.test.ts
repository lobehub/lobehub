import { buildAgentInput } from '@lobechat/heterogeneous-agents/spawn';
import { describe, expect, it } from 'vitest';

import { getHeterogeneousAgentDriver } from '.';
import type { HeterogeneousAgentBuildPlanParams } from './types';

/**
 * Golden launch plan of every one-shot CLI harness as Desktop starts it.
 * A launch refactor must leave this file unchanged, or name each changed line.
 */

const ONE_SHOT_TYPES = [
  'amp',
  'claude-code',
  'codebuddy',
  'codex',
  'kimi-code',
  'opencode',
  'qoder',
] as const;

const SCENARIOS: Record<string, Partial<HeterogeneousAgentBuildPlanParams>> = {
  'fresh': {},
  'resumed with session args': {
    args: ['--model', 'caller-model'],
    resumeSessionId: 'session-1',
  },
  'mcp config and permission prompts': {
    mcpConfigPath: '/tmp/mcp.json',
    permissionMode: 'default',
    permissionPrompts: true,
  },
  'permission mode without prompts': { permissionMode: 'default', permissionPrompts: false },
};

describe('desktop launch plan', () => {
  for (const agentType of ONE_SHOT_TYPES) {
    for (const [scenario, overrides] of Object.entries(SCENARIOS)) {
      it(`${agentType}: ${scenario}`, async () => {
        const plan = await getHeterogeneousAgentDriver(agentType).buildSpawnPlan({
          args: [],
          helpers: { buildAgentInput: (type, input) => buildAgentInput(type, input) },
          promptInput: 'hello',
          ...overrides,
        });

        expect(plan).toMatchSnapshot();
      });
    }
  }
});
