import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { getHarnessRuntime } from '@lobechat/heterogeneous-agents/spawn';
import { describe, expect, it } from 'vitest';

import { prepareHostedServerDefaultBinding } from './providerBindingHost';
import { buildHeterogeneousSpawnPlan } from './spawnPlan';

describe('prepareHostedServerDefaultBinding (OpenCode)', () => {
  it('retains private session storage across turns and isolates model changes', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'opencode-binding-'));
    const prepare = (model: string, sessionId: string) =>
      prepareHostedServerDefaultBinding({
        agentType: 'opencode',
        appStoragePath: root,
        args: [],
        endpoint: 'https://example.test',
        model,
        runtime: getHarnessRuntime('opencode'),
        sessionId,
      });
    try {
      const first = await prepare('model-a', 'turn-1');
      const resumed = await prepare('model-a', 'turn-2');
      const switched = await prepare('model-b', 'turn-3');
      expect(resumed.bindingKey).toBe(first.bindingKey);
      expect(resumed.env.XDG_DATA_HOME).toBe(first.env.XDG_DATA_HOME);
      expect(switched.bindingKey).not.toBe(first.bindingKey);
      expect(switched.env.XDG_DATA_HOME).not.toBe(first.env.XDG_DATA_HOME);
      expect((await stat(first.profileDir)).mode & 0o777).toBe(0o700);
      expect(await readFile(first.env.OPENCODE_CONFIG, 'utf8')).toBe('{}\n');
      expect((await stat(first.env.OPENCODE_CONFIG)).mode & 0o777).toBe(0o600);
      const spawn = await buildHeterogeneousSpawnPlan('opencode', {
        args: resumed.args,
        helpers: {
          buildAgentInput: async () => ({
            args: ['--file', '/tmp/image.png'],
            stdin: 'raw prompt',
          }),
        },
        promptInput: 'raw prompt',
        resumeSessionId: 'native-session',
      });
      expect(spawn.args).toEqual(expect.arrayContaining(['--session', 'native-session']));
      expect(spawn.args).toContain('--standalone');
      await first.cleanup();
      await expect(stat(first.runDir)).rejects.toThrow();
      await expect(stat(first.profileDir)).resolves.toBeDefined();
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });
});
