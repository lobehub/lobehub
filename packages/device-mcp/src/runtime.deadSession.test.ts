import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DeviceMcpRuntime } from './runtime';
import { isStaleSessionError } from './sessionGuards';

/**
 * A real stdio MCP server, so the failures are the ones the SDK raises. Every
 * tool run is appended to a file: the count shows whether a call ran twice.
 */
const SERVER = `
import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const reply = (id, result) =>
  process.stdout.write(JSON.stringify({ id, jsonrpc: '2.0', result }) + '\\n');

createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params } = JSON.parse(line);
  if (method === 'initialize')
    return reply(id, {
      capabilities: { resources: {}, tools: {} },
      protocolVersion: params.protocolVersion,
      serverInfo: { name: 'fixture', version: '1.0.0' },
    });
  if (method === 'tools/list')
    return reply(id, {
      tools: ['write', 'crash'].map((name) => ({ inputSchema: { type: 'object' }, name })),
    });
  if (method === 'resources/list') return reply(id, { resources: [] });
  if (method === 'resources/read')
    return reply(id, { contents: [{ text: '<p/>', uri: params.uri }] });
  if (method === 'tools/call') {
    appendFileSync(process.argv[2], params.name + '\\n');
    if (params.name === 'crash') process.exit(1);
    return reply(id, { content: [{ text: String(process.pid), type: 'text' }] });
  }
});
`;

describe('DeviceMcpRuntime — the pooled stdio process exits', () => {
  let dir: string;
  let runtime: DeviceMcpRuntime;
  let params: { args: string[]; command: string; name: string; type: 'stdio' };

  const runs = async () => (await readFile(path.join(dir, 'runs'), 'utf8')).trim().split('\n');
  const pooledClients = () => [...(runtime as any).pool.values()] as any[];

  /** Kill the process behind the only pooled session and wait until the SDK noticed. */
  const killPooledProcess = async () => {
    const [client] = pooledClients();
    process.kill(client.transport.pid, 'SIGKILL');
    await vi.waitFor(() => expect(client.mcp.transport).toBeUndefined());
  };

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'device-mcp-'));
    await writeFile(path.join(dir, 'server.mjs'), SERVER);
    await writeFile(path.join(dir, 'runs'), '');
    params = {
      args: [path.join(dir, 'server.mjs'), path.join(dir, 'runs')],
      command: process.execPath,
      name: 'fixture',
      type: 'stdio',
    };
    runtime = new DeviceMcpRuntime({
      getMediaUrl: async (key) => key,
      uploadMedia: async () => undefined,
    });
  });

  afterEach(async () => {
    await runtime.dispose();
    await rm(dir, { force: true, recursive: true });
  });

  it.each([false, true])(
    'runs the next tool call once, on a new process (mcpApps=%s)',
    async (mcpApps) => {
      const first = await runtime.runTool(params, 'write', {}, { mcpApps });
      await killPooledProcess();

      const second = await runtime.runTool(params, 'write', {}, { mcpApps });

      expect(second.success).toBe(true);
      expect(second.content).not.toBe(first.content);
      expect(await runs()).toEqual(['write', 'write']);
    },
  );

  it('shares one new process between concurrent calls', async () => {
    await runtime.runTool(params, 'write', {});
    await killPooledProcess();

    const [a, b] = await Promise.all([
      runtime.runTool(params, 'write', {}),
      runtime.runTool(params, 'write', {}),
    ]);

    expect(a.content).toBe(b.content);
    expect(await runs()).toEqual(['write', 'write', 'write']);
  });

  it('lists tools on a new process', async () => {
    await runtime.listTools(params);
    await killPooledProcess();

    await expect(runtime.listTools(params)).resolves.toHaveLength(2);
  });

  it("serves a view's read from a new process when the interactive one is gone", async () => {
    await runtime.runTool(
      params,
      'write',
      {},
      {
        interaction: { host: { request: vi.fn() } as any, signal: new AbortController().signal },
        mcpApps: true,
      },
    );
    await killPooledProcess();

    await expect(runtime.readUiResource(params, 'ui://app/view')).resolves.toMatchObject({
      contents: [{ text: '<p/>' }],
    });
  });

  it('does not run a tool again when the process exits during the call', async () => {
    await expect(runtime.runTool(params, 'crash', {})).rejects.toThrow('Connection closed');
    expect(await runs()).toEqual(['crash']);

    await expect(runtime.runTool(params, 'write', {})).resolves.toMatchObject({ success: true });
    expect(await runs()).toEqual(['crash', 'write']);
  });

  it('retries a call whose session closed after it was acquired, before anything was sent', async () => {
    await runtime.runTool(params, 'write', {});
    const [client] = pooledClients();
    const acquire = runtime.acquireClient.bind(runtime);
    vi.spyOn(runtime, 'acquireClient').mockImplementationOnce(async (...args) => {
      const acquired = await acquire(...args);
      await killPooledProcess();
      return acquired;
    });

    await expect(runtime.runTool(params, 'write', {})).resolves.toMatchObject({ success: true });
    expect(pooledClients()).not.toContain(client);
    expect(await runs()).toEqual(['write', 'write']);
  });

  it('does not run a call again when a later round of it finds the session closed', async () => {
    await runtime.runTool(params, 'write', {});
    const [client] = pooledClients();
    await killPooledProcess();

    // The round before this one already reached the server
    const error = await client
      .callTool('write', {}, { continuation: { inputRequired: {}, inputResponses: {}, round: 1 } })
      .catch((error_: unknown) => error_);

    expect(isStaleSessionError(error)).toBe(false);
    // While a call that has not started yet may move to another session
    await expect(client.callTool('write', {})).rejects.toSatisfy(isStaleSessionError);
    expect(await runs()).toEqual(['write']);
  });

  it('does not run a tool again when "Not connected" comes from handling its result', async () => {
    await runtime.acquireClient(params);
    const [client] = pooledClients();
    // Same message and class as the SDK's error, raised after the tool ran
    const callTool = client.callTool.bind(client);
    vi.spyOn(client, 'callTool').mockImplementation(async (...args: unknown[]) => {
      await callTool(...args);
      await killPooledProcess();
      throw new Error('Not connected');
    });

    await expect(runtime.runTool(params, 'write', {})).rejects.toThrow('Not connected');
    expect(await runs()).toEqual(['write']);
    // The closed session is still dropped
    expect(pooledClients()).toHaveLength(0);
  });
});
