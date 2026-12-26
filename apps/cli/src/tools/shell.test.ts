import { afterEach, describe, expect, it, vi } from 'vitest';

import { cleanupAllProcesses, getCommandOutput, killCommand, runCommand } from './shell';

describe('shell tools (integration wrapper)', () => {
  afterEach(() => {
    cleanupAllProcesses();
    vi.unstubAllEnvs();
  });

  it('should delegate runCommand to shared package', async () => {
    const result = await runCommand({ command: 'echo hello' });

    expect(result.success).toBe(true);
    expect(result.stdout).toContain('hello');
  });

  it('should strip ancestor agent-run identity and JWT file from spawned commands', async () => {
    vi.stubEnv('LOBEHUB_JWT_FILE', '/tmp/ancestor/jwt');
    vi.stubEnv('LOBEHUB_JWT', 'ancestor-jwt');
    vi.stubEnv('LOBEHUB_HETERO_TOKEN', 'ancestor-hetero-token');
    vi.stubEnv('LOBEHUB_WORKSPACE_ID', 'ws-ancestor');
    vi.stubEnv('LOBEHUB_OPERATION_ID', 'op-ancestor');
    vi.stubEnv('LOBEHUB_TOPIC_ID', 'tpc-ancestor');
    vi.stubEnv('LOBEHUB_AGENT_ID', 'agt-ancestor');
    vi.stubEnv('LOBEHUB_DEVICE_ID', 'dev-ancestor');
    vi.stubEnv('LOBEHUB_MODEL', 'model-ancestor');
    vi.stubEnv('LOBEHUB_PROVIDER', 'provider-ancestor');
    vi.stubEnv('LOBEHUB_TASK_ID', 'task-ancestor');
    vi.stubEnv('LOBEHUB_ASSISTANT_MESSAGE_ID', 'msg-ancestor');
    vi.stubEnv('LOBEHUB_AGENT_CREDENTIAL_RUN_DIR', '/tmp/ancestor-lease');
    vi.stubEnv('LOBEHUB_HETERO_EXEC_INHERIT_PROCESS_GROUP', '1');
    vi.stubEnv('LOBEHUB_SERVER', 'https://self-hosted.example.com');
    vi.stubEnv('LOBEHUB_CONNECT_SERVICE', '1');

    const inspectCmd =
      'node -e "console.log(JSON.stringify({ jwt: process.env.LOBEHUB_JWT, jwtFile: process.env.LOBEHUB_JWT_FILE, heteroToken: process.env.LOBEHUB_HETERO_TOKEN, op: process.env.LOBEHUB_OPERATION_ID, topic: process.env.LOBEHUB_TOPIC_ID, agent: process.env.LOBEHUB_AGENT_ID, device: process.env.LOBEHUB_DEVICE_ID, model: process.env.LOBEHUB_MODEL, provider: process.env.LOBEHUB_PROVIDER, task: process.env.LOBEHUB_TASK_ID, assistantMsg: process.env.LOBEHUB_ASSISTANT_MESSAGE_ID, leaseDir: process.env.LOBEHUB_AGENT_CREDENTIAL_RUN_DIR, pg: process.env.LOBEHUB_HETERO_EXEC_INHERIT_PROCESS_GROUP, ws: process.env.LOBEHUB_WORKSPACE_ID, server: process.env.LOBEHUB_SERVER, connectSvc: process.env.LOBEHUB_CONNECT_SERVICE }))"';

    const withRunSignIn = await runCommand({
      command: inspectCmd,
      env: {
        LOBEHUB_JWT: 'current-run-jwt',
        LOBEHUB_OPERATION_ID: 'op-current',
      },
    });
    expect(withRunSignIn.success).toBe(true);
    expect(JSON.parse(withRunSignIn.stdout!.trim())).toEqual({
      connectSvc: '1',
      jwt: 'current-run-jwt',
      op: 'op-current',
      server: 'https://self-hosted.example.com',
    });

    // A command whose run deliberately omits LOBEHUB_JWT (e.g. a share visitor) must not
    // inherit the launcher's hydrated ancestor JWT or run ids either.
    const withoutRunSignIn = await runCommand({
      command: inspectCmd,
      env: { LOBEHUB_OPERATION_ID: 'op-visitor' },
    });
    expect(withoutRunSignIn.success).toBe(true);
    expect(JSON.parse(withoutRunSignIn.stdout!.trim())).toEqual({
      connectSvc: '1',
      op: 'op-visitor',
      server: 'https://self-hosted.example.com',
    });
  });

  it('should delegate background commands and getCommandOutput', async () => {
    const bgResult = await runCommand({
      command: 'echo background && sleep 0.1',
      run_in_background: true,
    });

    expect(bgResult.success).toBe(true);
    expect(bgResult.shell_id).toBeDefined();

    await new Promise((r) => setTimeout(r, 200));

    const output = await getCommandOutput({ shell_id: bgResult.shell_id! });
    expect(output.success).toBe(true);
    expect(output.stdout).toContain('background');
  });

  it('should delegate killCommand', async () => {
    const bgResult = await runCommand({
      command: 'sleep 60',
      run_in_background: true,
    });

    const result = await killCommand({ shell_id: bgResult.shell_id! });
    expect(result.success).toBe(true);
  });

  it('should return error for unknown shell_id', async () => {
    const result = await getCommandOutput({ shell_id: 'unknown-id' });
    expect(result.success).toBe(false);
    expect(result.error).toContain('not found');
  });

  it('should cleanup all processes', async () => {
    await runCommand({ command: 'sleep 60', run_in_background: true });
    await runCommand({ command: 'sleep 60', run_in_background: true });

    cleanupAllProcesses();
    // No assertion needed — verifies no throw
  });
});
