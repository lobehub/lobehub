import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { disposeDeviceMcp, executeDeviceMcpCall } from './mcp';

const { createLambdaClient, uploadFileBuffer } = vi.hoisted(() => ({
  createLambdaClient: vi.fn((auth: { token: string }, workspaceId?: string) => ({
    auth,
    workspaceId,
  })),
  uploadFileBuffer: vi.fn(async (_client: unknown, _file: { fileType: string }) => ({
    url: 'https://files.example/frame.png',
  })),
}));

vi.mock('@lobechat/heterogeneous-agents/resolveCliCommand', () => ({
  resolveUserSpawnPath: async () => process.env.PATH,
}));
vi.mock('../utils/uploadLocalFile', () => ({ uploadFileBuffer }));
vi.mock('../api/client', () => ({ createLambdaClient }));

/** A real stdio server whose `read` returns an image, audio, resources and structured content. */
const call = {
  apiName: 'read',
  arguments: '{}',
  params: {
    args: [
      fileURLToPath(
        new URL(
          '../../../../src/libs/mcp/__tests__/fixtures/modelResultStdio.mjs',
          import.meta.url,
        ),
      ),
    ],
    command: process.execPath,
    name: 'model-fixture',
    type: 'stdio' as const,
  },
};
const login = (token: string) => ({
  serverUrl: 'https://lobehub.test',
  token,
  tokenType: 'jwt' as const,
});

afterEach(async () => {
  await disposeDeviceMcp();
});

describe('a call of a LobeHub server that sends no newer fields', () => {
  it('returns the result and uploads its media with the login of the moment, as before', async () => {
    let current = login('first');
    const result = await executeDeviceMcpCall(call, () => current);

    expect(result).toEqual({
      content: expect.stringContaining('![](https://files.example/frame.png)'),
      error: undefined,
      state: expect.objectContaining({
        structuredContent: { _meta: { private: 'not-for-model' }, answer: 42 },
      }),
      success: true,
    });
    // Neither the structured content nor a receipt field is new to this server.
    expect(result.content).not.toContain('{"answer":42}');

    current = login('refreshed');
    await executeDeviceMcpCall(call, () => current);

    expect(uploadFileBuffer.mock.calls.map(([, file]) => file.fileType)).toEqual([
      'image/png',
      'audio/wav',
      'image/png',
      'audio/wav',
    ]);
    const clients = createLambdaClient.mock.calls;
    expect(clients.map(([auth]) => auth.token)).toEqual([
      'first',
      'first',
      'refreshed',
      'refreshed',
    ]);
    // The upload stays in the personal space of the login.
    expect(clients.every(([, workspaceId]) => workspaceId === undefined)).toBe(true);
  });
});
