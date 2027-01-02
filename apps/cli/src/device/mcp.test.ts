import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  disposeDeviceMcp,
  executeDeviceMcpCall,
  listDeviceMcpTools,
  readDeviceMcpUiResource,
} from './mcp';

const { beginProducer, createLambdaClient, legacyRequest, resolveUserSpawnPath, uploadFileBuffer } =
  vi.hoisted(() => {
    const beginProducer = vi.fn(async () => ({ claimed: true, initiatorUserId: 'initiator' }));
    const legacyRequest = vi.fn();
    return {
      beginProducer,
      // The server's `mcpElicitation` procedures, as this device's login reaches them
      createLambdaClient: vi.fn(() => ({
        mcpElicitation: {
          beginProducer: { mutate: beginProducer },
          legacyRequest: { mutate: legacyRequest },
        },
      })),
      legacyRequest,
      resolveUserSpawnPath: vi.fn(async () => process.env.PATH),
      uploadFileBuffer: vi.fn(async () => ({ url: 'https://files.example/frame.png' })),
    };
  });

// The login-shell probe spawns the user's shell; the inherited PATH is enough here.
vi.mock('@lobechat/heterogeneous-agents/resolveCliCommand', () => ({ resolveUserSpawnPath }));
// Media blocks are uploaded through the server's file API; record the uploads only.
vi.mock('../utils/uploadLocalFile', () => ({ uploadFileBuffer }));
vi.mock('../api/client', () => ({ createLambdaClient }));

/** A real stdio MCP server exposing one `echo` tool; argv[2] records every spawn. */
const fixture = fileURLToPath(
  new URL('../../../../src/libs/mcp/__tests__/fixtures/legacyStdio.mjs', import.meta.url),
);

const stdioCall = (trace: string, env?: Record<string, string>) => ({
  apiName: 'echo',
  arguments: '{}',
  params: {
    args: [fixture, trace],
    command: process.execPath,
    env,
    name: 'echo-fixture',
    type: 'stdio' as const,
  },
});

const dirs: string[] = [];

/** A real stdio MCP Apps server: `show` renders a view, app-only `frame` returns an image. */
const appsFixture = fileURLToPath(
  new URL('../../../../src/libs/mcp/__tests__/fixtures/appsStdio.mjs', import.meta.url),
);
const appsParams = {
  args: [appsFixture],
  command: process.execPath,
  name: 'apps-fixture',
  type: 'stdio' as const,
};
const toolAuth = () => ({ accessToken: 'token', serverUrl: 'https://lobehub.test' }) as any;

afterEach(async () => {
  await disposeDeviceMcp();
  uploadFileBuffer.mockClear();
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { force: true, recursive: true })));
  resolveUserSpawnPath.mockClear();
  beginProducer.mockClear();
  createLambdaClient.mockClear();
  legacyRequest.mockReset();
});

describe('executeDeviceMcpCall', () => {
  it(
    'runs a tunneled stdio MCP tool on this machine and keeps its session across calls',
    { timeout: 20_000 },
    async () => {
      const dir = await mkdtemp(path.join(tmpdir(), 'cli-device-mcp-'));
      dirs.push(dir);
      const trace = path.join(dir, 'wire.txt');

      const first = await executeDeviceMcpCall(stdioCall(trace), () => undefined);
      const second = await executeDeviceMcpCall(stdioCall(trace), () => undefined);

      expect(first).toMatchObject({ content: 'Stdio MCP tool succeeded', success: true });
      expect(second).toMatchObject({ content: 'Stdio MCP tool succeeded', success: true });
      // One process served both calls: a stateful server keeps its state.
      const spawns = (await readFile(trace, 'utf8')).split('\n').filter((line) => line === 'spawn');
      expect(spawns).toHaveLength(1);
    },
  );

  it('spawns with the login-shell PATH unless the connector set its own', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'cli-device-mcp-'));
    dirs.push(dir);

    await executeDeviceMcpCall(stdioCall(path.join(dir, 'a.txt')), () => undefined);
    expect(resolveUserSpawnPath).toHaveBeenCalledTimes(1);

    await executeDeviceMcpCall(
      stdioCall(path.join(dir, 'b.txt'), { PATH: process.env.PATH ?? '' }),
      () => undefined,
    );
    expect(resolveUserSpawnPath).toHaveBeenCalledTimes(1);
  });

  it('reports a server that cannot start as a failed call instead of throwing', async () => {
    const result = await executeDeviceMcpCall(
      {
        apiName: 'echo',
        arguments: '{}',
        params: {
          args: [],
          command: 'lobehub-missing-mcp-server-binary',
          name: 'missing',
          type: 'stdio',
        },
      },
      () => undefined,
    );

    expect(result.success).toBe(false);
    expect(result.error).toBeTruthy();
  });
});

describe('one-use model receipt', () => {
  const tool = (apiName: string, workspaceId: string) => ({
    apiName,
    arguments: '{}',
    workspaceId,
    singleDispatch: true,
    expectedSchema: { type: 'object', properties: {} },
    params: {
      name: 'model-fixture',
      type: 'stdio' as const,
      command: process.execPath,
      args: [
        fileURLToPath(
          new URL(
            '../../../../src/libs/mcp/__tests__/fixtures/modelResultStdio.mjs',
            import.meta.url,
          ),
        ),
      ],
    },
  });
  it('isolates each concurrent media upload by issuer and workspace, preserving structured and embedded content', async () => {
    const outcomes = await Promise.all(
      ['first', 'second'].map((id) =>
        executeDeviceMcpCall(tool('read', id), () => ({
          serverUrl: 'https://fixture.invalid',
          token: id,
          tokenType: 'apiKey',
        })),
      ),
    );
    for (const response of outcomes) {
      expect(response.success).toBe(true);
      expect(response.content).toContain('![](https://files.example/frame.png)');
      expect(response.content).toContain('<resource type="audio"');
      expect(response.content).toContain('memo://local/1');
      expect(response.content).toContain('memo://local/2');
      expect(response.content).toContain('{"answer":42}');
      expect(JSON.stringify(response)).not.toContain('not-for-model');
    }
    expect(uploadFileBuffer).toHaveBeenCalledTimes(4);
    for (const id of ['first', 'second']) {
      expect(createLambdaClient).toHaveBeenCalledWith(expect.objectContaining({ token: id }), id);
    }
  });
  it('keeps a reported failure distinct from a transport failure', async () => {
    const failure = await executeDeviceMcpCall(tool('fail', 'one'), () => undefined);
    expect(failure).toMatchObject({ success: false, toolReportedError: true });
    const unavailable = await executeDeviceMcpCall(tool('missing', 'one'), () => undefined);
    expect(unavailable.success).toBe(false);
    expect(unavailable.toolReportedError).toBeUndefined();
  });
});

describe('executeDeviceMcpCall with MCP Apps', () => {
  it(
    'marks the view of a result when the call announces MCP Apps',
    { timeout: 20_000 },
    async () => {
      const result = await executeDeviceMcpCall(
        { apiName: 'show', arguments: '{}', params: { ...appsParams, mcpCall: { mcpApps: true } } },
        toolAuth,
      );

      expect(result.success).toBe(true);
      expect((result.state as any)?.mcpApp).toMatchObject({
        resourceUri: 'ui://apps-fixture/view',
      });
    },
  );

  it(
    "runs a view's app-only call and returns its media inline, without uploading it",
    { timeout: 20_000 },
    async () => {
      const result = await executeDeviceMcpCall(
        {
          apiName: 'frame',
          arguments: '{}',
          params: { ...appsParams, mcpCall: { fromApp: true, mcpApps: true } },
        },
        toolAuth,
      );

      expect(result.success).toBe(true);
      const image = (result.state as any)?.content?.find((block: any) => block.type === 'image');
      expect(image?.data).toBe(Buffer.from('frame-bytes').toString('base64'));
      expect(uploadFileBuffer).not.toHaveBeenCalled();
    },
  );

  it("refuses a model call to a view's app-only tool", { timeout: 20_000 }, async () => {
    const result = await executeDeviceMcpCall(
      { apiName: 'frame', arguments: '{}', params: { ...appsParams, mcpCall: { mcpApps: true } } },
      toolAuth,
    );

    expect(result.success).toBe(false);
    expect(uploadFileBuffer).not.toHaveBeenCalled();
  });
});

describe('readDeviceMcpUiResource', () => {
  it('reads a view from the pooled session its calls run on', { timeout: 20_000 }, async () => {
    const result = await readDeviceMcpUiResource({
      params: appsParams,
      uri: 'ui://apps-fixture/view',
    });

    expect(result.contents[0]).toMatchObject({ text: '<p>apps fixture</p>' });
  });

  it('refuses anything but a ui:// resource', async () => {
    await expect(
      readDeviceMcpUiResource({ params: appsParams, uri: 'file:///etc/passwd' }),
    ).rejects.toThrow();
  });
});

describe('executeDeviceMcpCall with MCP elicitation', () => {
  // Each test is its own invocation: a call with the identity of an earlier
  // one joins that one's receipt instead of running again
  let calls = 0;
  /** A real legacy stdio server whose `form` tool asks up to two questions. */
  const elicitingCall = (cancelOn?: AbortSignal) => ({
    apiName: 'form',
    arguments: '{}',
    cancelOn,
    params: {
      args: [
        fileURLToPath(
          new URL(
            '../../../../src/libs/mcp/__tests__/fixtures/legacyElicitationStdio.mjs',
            import.meta.url,
          ),
        ),
      ],
      command: process.execPath,
      elicitation: {
        deadline: Date.now() + 20_000,
        identity: {
          apiName: 'form',
          assistantMessageId: 'assistant',
          identifier: 'eliciting-fixture',
          operationId: 'op',
          toolCallId: `call_${++calls}`,
        },
        workspaceId: 'workspace',
      },
      name: 'eliciting-fixture',
      type: 'stdio' as const,
    },
  });
  const login = () => ({
    serverUrl: 'https://lobehub.test',
    token: 'jwt',
    tokenType: 'jwt' as const,
  });

  it.each([
    ['accept', { action: 'accept', content: { label: 'yes' } }, 'saved:yes', 2],
    ['decline', { action: 'decline' }, 'decline', 1],
    ['cancel', { action: 'cancel' }, 'cancel', 1],
  ] as const)(
    'asks the conversation the call belongs to and relays a %s answer to the MCP server',
    { timeout: 20_000 },
    async (_action, answer, content, questions) => {
      legacyRequest.mockResolvedValue(answer);

      const result = await executeDeviceMcpCall(elicitingCall(), login);

      expect(result).toMatchObject({ content, success: true });
      expect(createLambdaClient).toHaveBeenCalledWith(login(), 'workspace');
      expect(beginProducer).toHaveBeenCalledOnce();
      expect(legacyRequest).toHaveBeenCalledTimes(questions);
      expect(legacyRequest.mock.calls[0][0]).toMatchObject({
        identity: { operationId: 'op', toolCallId: `call_${calls}` },
        request: { message: 'Round 1', mode: 'form' },
      });
    },
  );

  it(
    'answers cancel to a pending question once the connection that delivered the call is lost',
    { timeout: 20_000 },
    async () => {
      const lost = new AbortController();
      legacyRequest.mockImplementation(
        (_input: unknown, { signal }: { signal: AbortSignal }) =>
          new Promise((_resolve, reject) => {
            signal.addEventListener('abort', () => reject(signal.reason));
            lost.abort();
          }),
      );

      const result = await executeDeviceMcpCall(elicitingCall(lost.signal), login);

      expect(result).toMatchObject({ content: 'cancel', success: true });
    },
  );

  it.each([
    [
      'an API key',
      () => ({ serverUrl: 'https://lobehub.test', token: 'key', tokenType: 'apiKey' as const }),
    ],
    ['a managed device token', () => undefined],
  ])(
    'offers no elicitation on a session signed in with %s',
    { timeout: 20_000 },
    async (_label, auth) => {
      const result = await executeDeviceMcpCall(elicitingCall(), auth);

      // The MCP server sees a client without the capability and cannot ask
      expect(result.success).toBe(false);
      expect(beginProducer).not.toHaveBeenCalled();
      expect(legacyRequest).not.toHaveBeenCalled();
    },
  );
});

describe('listDeviceMcpTools', () => {
  it(
    'lists a stdio server on the pooled session its tunneled calls then reuse',
    { timeout: 20_000 },
    async () => {
      const dir = await mkdtemp(path.join(tmpdir(), 'cli-device-mcp-'));
      dirs.push(dir);
      const trace = path.join(dir, 'wire.txt');
      const { params } = stdioCall(trace);

      const tools = await listDeviceMcpTools({ params });
      const call = await executeDeviceMcpCall(stdioCall(trace), () => undefined);

      // As listed, for the server to map like its own listings
      expect(tools.map((tool) => tool.name)).toEqual(['echo']);
      expect(tools[0].inputSchema).toBeDefined();
      expect(call).toMatchObject({ success: true });
      const spawns = (await readFile(trace, 'utf8')).split('\n').filter((line) => line === 'spawn');
      expect(spawns).toHaveLength(1);
    },
  );

  it('fails with the reason when the server cannot start', async () => {
    await expect(
      listDeviceMcpTools({
        params: {
          args: [],
          command: 'lobehub-missing-mcp-server-binary',
          name: 'x',
          type: 'stdio',
        },
      }),
    ).rejects.toThrow();
  });
});
