import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { resolveExecRunContext } from './execRunContext';

const { mint, approve, resolveWorkspaceId } = vi.hoisted(() => ({
  approve: vi.fn(),
  mint: vi.fn(),
  resolveWorkspaceId: vi.fn(),
}));

vi.mock('../api/client', () => ({
  createLambdaClient: () => ({ device: { mintDeviceRunContext: { mutate: mint } } }),
}));
vi.mock('../api/workspace', () => ({ resolveWorkspaceId }));
vi.mock('./execToken', () => ({
  awaitExecApproval: approve,
  needsExecApproval: (error: Error) => error.message.includes('needs approval'),
}));

const auth = { serverUrl: 'https://app.test', token: 'source-jwt', tokenType: 'jwt' as const };
const context = {
  agentId: 'agent-1',
  deviceId: 'device-1',
  model: 'model-1',
  operationId: 'op-1',
  provider: 'provider-1',
  runToken: 'device-run-jwt',
  topicId: 'topic-1',
  workspaceId: '',
};
const params = { auth, command: 'script', deviceId: 'device-1', env: { CUSTOM: 'value' } };

describe('resolveExecRunContext', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubEnv('LOBEHUB_TOPIC_ID', undefined);
    vi.stubEnv('LOBEHUB_OPERATION_ID', undefined);
    vi.stubEnv('LOBEHUB_JWT', undefined);
    vi.stubEnv('LOBEHUB_WORKSPACE_ID', undefined);
    resolveWorkspaceId.mockReturnValue(undefined);
    mint.mockResolvedValue(context);
  });
  afterEach(() => vi.unstubAllEnvs());
  const run = () => {
    vi.stubEnv('LOBEHUB_TOPIC_ID', 'topic-1');
    vi.stubEnv('LOBEHUB_OPERATION_ID', 'op-1');
    vi.stubEnv('LOBEHUB_JWT', 'source-jwt');
    vi.stubEnv('UNRELATED_SECRET', 'do-not-copy');
  };

  it('leaves ordinary terminal exec untouched, even with explicit env', async () => {
    await expect(resolveExecRunContext(params)).resolves.toBeUndefined();
    expect(mint).not.toHaveBeenCalled();
  });

  it('copies only server-issued identity and explicit business env, not the source token or environment', async () => {
    run();
    const result = await resolveExecRunContext(params);
    expect(mint).toHaveBeenCalledWith({
      deviceId: 'device-1',
      operationId: 'op-1',
      topicId: 'topic-1',
    });
    expect(result?.env).toEqual({
      CUSTOM: 'value',
      LOBEHUB_AGENT_CREDENTIAL_RUN_DIR: '',
      LOBEHUB_AGENT_ID: 'agent-1',
      LOBEHUB_ANTIGRAVITY_GEMINI_DIR: '',
      LOBEHUB_ASSISTANT_MESSAGE_ID: '',
      LOBEHUB_DEVICE_ID: 'device-1',
      LOBEHUB_JWT: 'device-run-jwt',
      LOBEHUB_JWT_FILE: '',
      LOBEHUB_MODEL: 'model-1',
      LOBEHUB_OPERATION_ID: 'op-1',
      LOBEHUB_PROVIDER: 'provider-1',
      LOBEHUB_SERVER: 'https://app.test',
      LOBEHUB_TOPIC_ID: 'topic-1',
      LOBEHUB_TASK_ID: '',
      LOBEHUB_WORKSPACE_ID: '',
    });
  });

  it('allows the matching explicitly supplied IDs from existing skills', async () => {
    run();
    await expect(
      resolveExecRunContext({
        ...params,
        env: { LOBEHUB_TOPIC_ID: 'topic-1', LOBEHUB_OPERATION_ID: 'op-1' },
      }),
    ).resolves.toMatchObject({ env: { LOBEHUB_JWT: 'device-run-jwt' } });
  });

  it('refuses credentials in argv env, a gateway override, mismatched workspace or topic', async () => {
    run();
    await expect(resolveExecRunContext({ ...params, env: { LOBEHUB_JWT: 'raw' } })).rejects.toThrow(
      'own LobeHub sign-in',
    );
    await expect(
      resolveExecRunContext({ ...params, gatewayOverride: 'https://arbitrary.test' }),
    ).rejects.toThrow('gateway');
    await expect(resolveExecRunContext({ ...params, workspaceId: 'wrong' })).rejects.toThrow(
      'cannot switch',
    );
    await expect(
      resolveExecRunContext({ ...params, env: { LOBEHUB_TOPIC_ID: 'wrong' } }),
    ).rejects.toThrow('cannot override');
  });

  it('does not fallback on old server or consent refusal', async () => {
    run();
    mint.mockRejectedValueOnce(
      Object.assign(new Error('No mutation procedure'), { data: { code: 'NOT_FOUND' } }),
    );
    await expect(resolveExecRunContext(params)).rejects.toThrow('does not yet support');
    mint.mockRejectedValueOnce(new Error('FORBIDDEN'));
    await expect(resolveExecRunContext(params)).rejects.toThrow('FORBIDDEN');
    expect(approve).not.toHaveBeenCalled();
  });

  it('keeps local-only execution for an unflagged cloud run without giving it the machine login', async () => {
    run();
    const token = [
      'h',
      Buffer.from(JSON.stringify({ purpose: 'cli-sandbox' })).toString('base64url'),
      's',
    ].join('.');
    vi.stubEnv('LOBEHUB_JWT', token);
    await expect(
      resolveExecRunContext({ ...params, auth: { ...auth, token } }),
    ).resolves.toMatchObject({
      env: { LOBEHUB_JWT: '', LOBEHUB_OPERATION_ID: 'op-1', LOBEHUB_TOPIC_ID: 'topic-1' },
    });
    expect(mint).not.toHaveBeenCalled();
  });

  it('derives the operation as well as workspace when the signed token is the only ambient identity', async () => {
    const token = [
      'h',
      Buffer.from(
        JSON.stringify({
          purpose: 'cli-sandbox',
          device_exec_operation_id: 'op-1',
          device_exec_workspace_id: 'ws-1',
        }),
      ).toString('base64url'),
      's',
    ].join('.');
    vi.stubEnv('LOBEHUB_JWT', token);
    mint.mockResolvedValue({ ...context, workspaceId: 'ws-1' });
    const scopedParams = { ...params, auth: { ...auth, token } };
    await expect(resolveExecRunContext(scopedParams)).resolves.toMatchObject({
      env: {
        LOBEHUB_OPERATION_ID: 'op-1',
        LOBEHUB_TOPIC_ID: 'topic-1',
        LOBEHUB_WORKSPACE_ID: 'ws-1',
        LOBEHUB_JWT_FILE: '',
      },
      workspaceId: 'ws-1',
    });
    vi.stubEnv('LOBEHUB_OPERATION_ID', 'op-other');
    await expect(resolveExecRunContext(scopedParams)).rejects.toThrow(
      'cannot switch the operation',
    );
  });

  it('matches the signed workspace when ambient workspace is absent and rejects mismatches', async () => {
    run();
    const token = [
      'h',
      Buffer.from(
        JSON.stringify({
          purpose: 'cli-sandbox',
          device_exec_operation_id: 'op-1',
          device_exec_workspace_id: 'ws-1',
        }),
      ).toString('base64url'),
      's',
    ].join('.');
    vi.stubEnv('LOBEHUB_JWT', token);
    const scopedParams = { ...params, auth: { ...auth, token } };
    mint.mockResolvedValue({ ...context, workspaceId: 'ws-1' });
    await expect(resolveExecRunContext(scopedParams)).resolves.toMatchObject({
      env: { LOBEHUB_WORKSPACE_ID: 'ws-1' },
      workspaceId: 'ws-1',
    });
    await expect(resolveExecRunContext({ ...scopedParams, workspaceId: 'wrong' })).rejects.toThrow(
      'cannot switch',
    );
    vi.stubEnv('LOBEHUB_WORKSPACE_ID', 'wrong');
    resolveWorkspaceId.mockReturnValue('wrong');
    await expect(resolveExecRunContext(scopedParams)).rejects.toThrow('cannot switch');
  });

  it('uses the existing workspace approval path, then rechecks the context', async () => {
    run();
    resolveWorkspaceId.mockReturnValue('ws-1');
    mint
      .mockRejectedValueOnce(new Error('needs approval'))
      .mockResolvedValueOnce({ ...context, workspaceId: 'ws-1' });
    await expect(resolveExecRunContext({ ...params, workspaceId: 'ws-1' })).resolves.toHaveProperty(
      'env.LOBEHUB_WORKSPACE_ID',
      'ws-1',
    );
    expect(approve).toHaveBeenCalledWith(auth, 'ws-1', 'device-1', { command: 'script' });
    expect(mint).toHaveBeenCalledTimes(2);
  });
});
