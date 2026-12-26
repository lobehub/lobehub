import { mkdir, mkdtemp, readFile, realpath, rm, symlink, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { executeDeviceMcpCall } from './mcp';
import { trustedMcpRoots } from './mcpRoots';

let home: string;
let directory: string;
const scope = {
  userId: 'owner',
  workspaceId: 'workspace',
  deviceId: 'device',
  serverUrl: 'https://service.test',
};
function params(mode: string) {
  return {
    type: 'stdio' as const,
    name: 'fixture',
    command: process.execPath,
    args: [
      fileURLToPath(new URL('./__tests__/fixtures/roots.mjs', import.meta.url)),
      path.join(home, 'wire'),
      mode,
    ],
  };
}
function allow(mode: string, root = directory) {
  const { name, command, args } = params(mode);
  vi.stubEnv(
    'LOBEHUB_CLI_MCP_ROOTS',
    JSON.stringify([{ ...scope, name, command, args, directories: [root] }]),
  );
}
beforeEach(async () => {
  home = await realpath(await mkdtemp(path.join(tmpdir(), 'loop-roots-')));
  directory = path.join(home, 'allowed');
  await mkdir(directory);
  vi.stubEnv('HOME', home);
  vi.stubEnv('LOBEHUB_CLI_API_KEY', 'must-not-reach-stdio');
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(home, { force: true, recursive: true });
});
async function invoke(mode: string) {
  const config = params(mode);
  return executeDeviceMcpCall(
    {
      params: {
        ...config,
        protocolVersion: mode === 'legacy' || mode === 'dead' ? 'legacy' : '2026-07-28',
        env: { PATH: path.dirname(process.execPath) },
      },
      roots: await trustedMcpRoots(config, scope),
      apiName: 'check',
      arguments: '{}',
      expectedSchema: mode === 'changed' ? { type: 'object', properties: {} } : { type: 'object' },
      singleDispatch: true,
      timeout: 1800,
      cancelOn: AbortSignal.timeout(3000),
    },
    () => undefined,
  );
}
describe('device-local MCP roots', () => {
  it('does not send a call when a same-name tool changed its schema', async () => {
    allow('changed');
    expect((await invoke('changed')).success).toBe(false);
    const wire = await readFile(path.join(home, 'wire'), 'utf8');
    expect(wire).toContain('tools/list');
    expect(wire).not.toContain('tools/call');
  });
  it.each(['legacy', 'modern'])(
    'answers a bound request over a real %s process and disconnects',
    async (mode) => {
      allow(mode);
      const result = await invoke(mode);
      expect(result).toMatchObject({ success: true, content: 'listed' });
      const log = await readFile(path.join(home, 'wire'), 'utf8');
      expect(log.match(/^spawn/gm)).toHaveLength(1);
      expect(log).toContain(JSON.stringify([{ uri: pathToFileURL(directory).href }]));
      expect(JSON.stringify(result)).not.toContain(home);
    },
  );
  it('requires all identity and command fields, excludes environment overrides and broad roots', async () => {
    const config = params('legacy');
    expect(await trustedMcpRoots(config, scope)).toBeUndefined();
    allow('legacy');
    for (const field of Object.keys(scope)) {
      expect(await trustedMcpRoots(config, { ...scope, [field]: 'other' })).toBeUndefined();
    }
    for (const change of [
      { args: ['other'] },
      { name: 'other' },
      { command: 'other' },
      { env: { PATH: 'other' } },
    ]) {
      expect(await trustedMcpRoots({ ...config, ...change }, scope)).toBeUndefined();
    }
    for (const root of [home, path.dirname(home), path.parse(home).root, './relative']) {
      allow('legacy', root);
      expect(await trustedMcpRoots(config, scope)).toBeUndefined();
    }
  });
  it('rechecks a grant if the root link switches or permission goes away', async () => {
    const link = path.join(home, 'link');
    await symlink(directory, link);
    allow('legacy', link);
    const list = await trustedMcpRoots(params('legacy'), scope);
    expect(await list?.()).toEqual([{ uri: pathToFileURL(directory).href }]);
    const other = path.join(home, 'other');
    await mkdir(other);
    await unlink(link);
    await symlink(other, link);
    await expect(list!()).rejects.toThrow('no longer valid');
    allow('legacy');
    const original = await trustedMcpRoots(params('legacy'), scope);
    vi.stubEnv('LOBEHUB_CLI_MCP_ROOTS', '[]');
    await expect(original!()).rejects.toThrow('no longer valid');
  });
  it('rejects a sampling request mixed into an otherwise permitted request', async () => {
    allow('mixed');
    expect((await invoke('mixed')).success).toBe(false);
    const wire = await readFile(path.join(home, 'wire'), 'utf8');
    expect(wire.match(/^tools\/call/gm)).toHaveLength(1);
    expect(wire).not.toContain(directory);
  });
  it('never starts a second process to diagnose an early exit', async () => {
    expect((await invoke('dead')).success).toBe(false);
    expect(await readFile(path.join(home, 'wire'), 'utf8')).toBe('spawn\n');
  });
});
