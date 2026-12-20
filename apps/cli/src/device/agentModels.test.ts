import { listHeterogeneousAgentModels } from '@lobechat/heterogeneous-agents/models';
import { afterEach, expect, it, vi } from 'vitest';

import { listDeviceAgentModels } from './agentModels';

vi.mock('@lobechat/heterogeneous-agents/models', () => ({ listHeterogeneousAgentModels: vi.fn() }));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it('merges defined overrides for the probe without changing the parent environment', async () => {
  vi.stubEnv('PROBE_INHERITED', 'local');
  vi.stubEnv('PROBE_OVERRIDE', 'before');
  const options = { type: 'codex' as const, env: { PROBE_OVERRIDE: 'after', PROBE_EMPTY: '' } };
  await listDeviceAgentModels(options);
  const { env, type } = vi.mocked(listHeterogeneousAgentModels).mock.calls[0][0];
  expect(type).toBe('codex');
  expect(env?.PROBE_EMPTY).toBe('');
  expect(env?.PROBE_INHERITED).toBe('local');
  expect(env?.PROBE_OVERRIDE).toBe('after');
  expect(Object.values(env ?? {}).every((v) => typeof v === 'string')).toBe(true);
  expect(process.env.PROBE_OVERRIDE).toBe('before');
});
