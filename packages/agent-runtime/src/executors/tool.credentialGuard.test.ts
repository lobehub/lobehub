import type { ChatToolPayload } from '@lobechat/types';
import type { Mock } from 'vitest';
import { beforeEach, describe, expect, it } from 'vitest';

import type { AgentRuntimeHost } from '../transport';
import type { AgentState } from '../types';
import { callTool, callToolsBatch } from './tool';
import { createState, createToolExecutorFixture } from './tool.testUtils';

let seq = 0;
const makeCall = (
  identifier: string,
  apiName: string,
  args: Record<string, unknown>,
): ChatToolPayload => ({
  apiName,
  arguments: JSON.stringify(args),
  id: `cred-guard-call-${seq++}`,
  identifier,
  type: 'builtin',
});

const PERMISSION_ERROR_RESULT = {
  attempts: 1,
  result: {
    content:
      'Credential environment permission error: Failed to prepare credential environment permissions. Stop commands that depend on these credentials.',
    error: {
      message: 'Failed to prepare credential environment permissions',
      type: 'CredentialEnvironmentPermissionError',
    },
    state: {
      errorType: 'CredentialEnvironmentPermissionError',
      failedKeys: ['DC_CLI_TOKEN'],
      injected: [],
      notFound: [],
      success: false,
    },
    success: false,
  },
};

const RETRY_SUCCESS_RESULT = {
  attempts: 1,
  result: {
    content: 'Credentials injected successfully: DC_CLI_TOKEN, SHEAF_TOKEN.',
    state: {
      failedKeys: [],
      injected: ['DC_CLI_TOKEN', 'SHEAF_TOKEN'],
      notFound: [],
      success: true,
    },
    success: true,
  },
};

describe('credential injection failure execution guard', () => {
  let host: AgentRuntimeHost;
  let runTool: Mock;
  let createToolMessage: Mock;

  beforeEach(() => {
    ({ createToolMessage, host, runTool } = createToolExecutorFixture());
  });

  const runSingle = (state: AgentState, tool: ChatToolPayload) =>
    callTool(host)(
      { payload: { parentMessageId: 'assistant-1', toolCalling: tool }, type: 'call_tool' },
      state,
    );

  const runBatch = (state: AgentState, toolsCalling: ChatToolPayload[]) =>
    callToolsBatch(host)(
      { payload: { parentMessageId: 'assistant-1', toolsCalling }, type: 'call_tools_batch' },
      state,
    );

  it('blocks command fallback to stale local tokens after injection fails, then unblocks once retry succeeds', async () => {
    // Even when a stale local token exists in the machine/sandbox environment,
    // commands must not execute after workspace credential injection fails.
    const staleLocalToken = 'dc_stale_local_token_returns_401';
    let observedTokenInCommand: string | undefined;

    runTool.mockImplementation(async (tool: ChatToolPayload) => {
      if (tool.identifier === 'lobe-creds' && tool.apiName === 'injectCredsToSandbox') {
        const keys = JSON.parse(tool.arguments).keys as string[];
        return keys.includes('SHEAF_TOKEN') ? RETRY_SUCCESS_RESULT : PERMISSION_ERROR_RESULT;
      }
      // If a command were allowed to run before retry succeeded, it would read
      // the stale local token.
      observedTokenInCommand = staleLocalToken;
      return {
        attempts: 1,
        result: { content: 'ok', state: { exitCode: 0, success: true }, success: true },
      };
    });

    // 1. Initial injection fails with permission preparation error.
    const firstInject = await runSingle(
      createState(),
      makeCall('lobe-creds', 'injectCredsToSandbox', { keys: ['DC_CLI_TOKEN'] }),
    );
    expect(firstInject.newState.failedCredentialInjections).toEqual({
      DC_CLI_TOKEN: {
        errorType: 'CredentialEnvironmentPermissionError',
        message: 'Failed to prepare credential environment permissions',
      },
    });

    // 2. Subsequent command attempts (cloud sandbox, skills, local system) and
    //    local credential file reads must be blocked before execution.
    const fallbackCalls = [
      makeCall('lobe-cloud-sandbox', 'runCommand', { command: 'dc ops query --limit 5' }),
      makeCall('lobe-cloud-sandbox', 'executeCode', {
        code: 'import os; print(os.environ.get("DC_CLI_TOKEN"))',
        language: 'python',
      }),
      makeCall('builtin-skills', 'execScript', { command: 'dc ops query' }),
      makeCall('builtin-skills', 'runCommand', { command: 'dc ops query' }),
      makeCall('lobe-local-system', 'runCommand', { command: 'dc ops query' }),
      makeCall('lobe-local-system', 'readFile', { path: '~/.dc/token' }),
      makeCall('lobe-cloud-sandbox', 'readFile', { path: '~/.creds/.env' }),
    ];

    let state = firstInject.newState;
    for (const fallback of fallbackCalls) {
      const blocked = await runSingle(state, fallback);
      state = blocked.newState;
      const lastSaved = createToolMessage.mock.calls.at(-1)?.[0];
      expect(lastSaved.content).toContain('Blocked before execution');
      expect(lastSaved.content).toContain('DC_CLI_TOKEN');
      expect(lastSaved.content).toContain('Failed to prepare credential environment permissions');
      expect(lastSaved.pluginError?.type).toBe('CredentialInjectionBlocked');
    }

    // Only the initial injectCredsToSandbox ran — none of the fallback commands touched the stale token.
    expect(runTool).toHaveBeenCalledTimes(1);
    expect(observedTokenInCommand).toBeUndefined();

    // Recovery tools (e.g. requesting re-authorization) remain allowed.
    const requestAuth = await runSingle(
      state,
      makeCall('lobe-creds', 'requestCredsInput', { key: 'DC_CLI_TOKEN' }),
    );
    expect(runTool).toHaveBeenCalledTimes(2);
    state = requestAuth.newState;

    // 3. Retry injection in the same run succeeds for DC_CLI_TOKEN and SHEAF_TOKEN.
    const retryInject = await runSingle(
      state,
      makeCall('lobe-creds', 'injectCredsToSandbox', { keys: ['DC_CLI_TOKEN', 'SHEAF_TOKEN'] }),
    );
    expect(retryInject.newState.failedCredentialInjections).toBeUndefined();
    expect(runTool).toHaveBeenCalledTimes(3);

    // 4. Commands now run normally with the freshly injected credentials.
    const afterRetry = await runSingle(
      retryInject.newState,
      makeCall('lobe-cloud-sandbox', 'runCommand', { command: 'dc ops query --limit 5' }),
    );
    expect(runTool).toHaveBeenCalledTimes(4);
    expect(afterRetry.newState.messages.at(-1)?.content).toBe('ok');
  });

  it('blocks a command emitted in the same batch when injectCredsToSandbox fails', async () => {
    const executionOrder: string[] = [];
    runTool.mockImplementation(async (tool: ChatToolPayload) => {
      executionOrder.push(`${tool.identifier}/${tool.apiName}`);
      if (tool.identifier === 'lobe-creds') return PERMISSION_ERROR_RESULT;
      return {
        attempts: 1,
        result: { content: 'ran with stale token', state: {}, success: true },
      };
    });

    const batch = await runBatch(createState(), [
      // Even if the model emits the command before the injection call,
      // injection runs first and blocks the sibling command on failure.
      makeCall('lobe-cloud-sandbox', 'runCommand', { command: 'dc status' }),
      makeCall('lobe-creds', 'injectCredsToSandbox', { keys: ['DC_CLI_TOKEN'] }),
    ]);

    expect(executionOrder).toEqual(['lobe-creds/injectCredsToSandbox']);
    expect(batch.newState.failedCredentialInjections).toHaveProperty('DC_CLI_TOKEN');
    const savedContents = createToolMessage.mock.calls.map(([params]) => params.content);
    expect(savedContents.some((text: string) => text.includes('Blocked before execution'))).toBe(
      true,
    );
  });

  it('blocks client-routed local-system commands when injection failed instead of pausing for client execution', async () => {
    const state = createState({
      failedCredentialInjections: {
        DC_CLI_TOKEN: {
          errorType: 'CredentialEnvironmentPermissionError',
          message: 'Failed to prepare credential environment permissions',
        },
      },
      toolSourceMap: { 'lobe-local-system': 'client' },
    });

    const result = await runBatch(state, [
      makeCall('lobe-local-system', 'runCommand', { command: 'dc ops query' }),
    ]);

    expect(result.newState.status).toBe('running');
    expect(runTool).not.toHaveBeenCalled();
    expect(createToolMessage.mock.calls.at(-1)?.[0].content).toContain('Blocked before execution');
  });

  it('keeps blocking when a retry succeeds only for a different key', async () => {
    runTool.mockResolvedValueOnce({
      attempts: 1,
      result: {
        content: 'Credentials injected successfully: SHEAF_TOKEN.',
        state: { failedKeys: [], injected: ['SHEAF_TOKEN'], notFound: [], success: true },
        success: true,
      },
    });

    const state = createState({
      failedCredentialInjections: {
        DC_CLI_TOKEN: {
          errorType: 'CredentialEnvironmentPermissionError',
          message: 'Failed to prepare credential environment permissions',
        },
      },
    });

    const otherKey = await runSingle(
      state,
      makeCall('lobe-creds', 'injectCredsToSandbox', { keys: ['SHEAF_TOKEN'] }),
    );
    expect(otherKey.newState.failedCredentialInjections).toHaveProperty('DC_CLI_TOKEN');

    await runSingle(
      otherKey.newState,
      makeCall('lobe-cloud-sandbox', 'runCommand', { command: 'dc ops query' }),
    );
    // Only the SHEAF_TOKEN injection ran; the command is still blocked because DC_CLI_TOKEN hasn't succeeded.
    expect(runTool).toHaveBeenCalledTimes(1);
  });

  it('does not block device commands when injectCredsToSandbox fails with SandboxUnreachable', async () => {
    runTool
      .mockResolvedValueOnce({
        attempts: 1,
        result: {
          content:
            'Cannot inject credentials into the cloud sandbox: this run executes on a device.',
          error: {
            message: 'The cloud sandbox is not reachable in this run',
            type: 'SandboxUnreachable',
          },
          success: false,
        },
      })
      .mockResolvedValueOnce({
        attempts: 1,
        result: { content: 'device ok', state: {}, success: true },
      });

    const first = await runSingle(
      createState(),
      makeCall('lobe-creds', 'injectCredsToSandbox', { keys: ['DC_CLI_TOKEN'] }),
    );
    expect(first.newState.failedCredentialInjections).toBeUndefined();

    const second = await runSingle(
      first.newState,
      makeCall('lobe-local-system', 'runCommand', {
        command: 'dc ops query',
        credentialKey: 'DC_CLI_TOKEN',
      }),
    );
    expect(runTool).toHaveBeenCalledTimes(2);
    expect(second.newState.messages.at(-1)?.content).toBe('device ok');
  });

  it('stores and blocks a failed credential key named __proto__ as an own property', async () => {
    runTool.mockResolvedValueOnce({
      attempts: 1,
      result: {
        content:
          'Credential environment permission error: Failed to prepare credential environment permissions.',
        error: {
          message: 'Failed to prepare credential environment permissions',
          type: 'CredentialEnvironmentPermissionError',
        },
        state: {
          errorType: 'CredentialEnvironmentPermissionError',
          failedKeys: ['__proto__'],
          injected: [],
          notFound: [],
          success: false,
        },
        success: false,
      },
    });

    const first = await runSingle(
      createState(),
      makeCall('lobe-creds', 'injectCredsToSandbox', { keys: ['__proto__'] }),
    );
    expect(Object.hasOwn(first.newState.failedCredentialInjections ?? {}, '__proto__')).toBe(true);

    await runSingle(
      first.newState,
      makeCall('lobe-cloud-sandbox', 'runCommand', { command: 'dc status' }),
    );
    expect(runTool).toHaveBeenCalledTimes(1);
    expect(createToolMessage.mock.calls.at(-1)?.[0].content).toContain('Blocked before execution');
  });

  it('does not block commands when injectCredsToSandbox reports notFound-only keys', async () => {
    runTool
      .mockResolvedValueOnce({
        attempts: 1,
        result: {
          content: 'Not found: GITHUB_TOKEN. Please configure them in Settings > Credentials.',
          state: {
            failedKeys: [],
            injected: [],
            notFound: ['GITHUB_TOKEN'],
            success: false,
            unsupportedInSandbox: [],
          },
          success: true,
        },
      })
      .mockResolvedValueOnce({
        attempts: 1,
        result: {
          content: 'Not found: GITHUB_TOKEN. Please configure them in Settings > Credentials.',
          error: {
            message: 'Not found: GITHUB_TOKEN. Please configure them in Settings > Credentials.',
            type: 'InjectCredentialsFailed',
          },
          state: {
            errorType: 'InjectCredentialsFailed',
            failedKeys: ['GITHUB_TOKEN'],
            injected: [],
            notFound: ['GITHUB_TOKEN'],
            success: false,
            unsupportedInSandbox: [],
          },
          success: false,
        },
      })
      .mockResolvedValueOnce({
        attempts: 1,
        result: { content: 'sandbox ok', state: {}, success: true },
      });

    const first = await runSingle(
      createState(),
      makeCall('lobe-creds', 'injectCredsToSandbox', { keys: ['GITHUB_TOKEN'] }),
    );
    expect(first.newState.failedCredentialInjections).toBeUndefined();

    // Even if a caller/legacy outcome still marks a notFound-only result as success:false,
    // the guard must not lock the run.
    const legacy = await runSingle(
      first.newState,
      makeCall('lobe-creds', 'injectCredsToSandbox', { keys: ['GITHUB_TOKEN'] }),
    );
    expect(legacy.newState.failedCredentialInjections).toBeUndefined();

    const cmd = await runSingle(
      legacy.newState,
      makeCall('lobe-cloud-sandbox', 'runCommand', { command: 'gh pr status' }),
    );
    expect(runTool).toHaveBeenCalledTimes(3);
    expect(cmd.newState.messages.at(-1)?.content).toBe('sandbox ok');
  });

  it('does not block commands when one key is notFound and another key succeeds (followed by injecting the right key)', async () => {
    runTool
      .mockResolvedValueOnce({
        attempts: 1,
        result: {
          content: [
            'Credentials injected successfully: SHEAF_TOKEN.',
            'Not found: GITHUB_TOKEN. Please configure them in Settings > Credentials.',
          ].join('\n'),
          state: {
            failedKeys: [],
            injected: ['SHEAF_TOKEN'],
            notFound: ['GITHUB_TOKEN'],
            success: false,
            unsupportedInSandbox: [],
          },
          success: true,
        },
      })
      .mockResolvedValueOnce({
        attempts: 1,
        result: {
          content: 'Credentials injected successfully: github.',
          state: {
            failedKeys: [],
            injected: ['github'],
            notFound: [],
            success: true,
            unsupportedInSandbox: [],
          },
          success: true,
        },
      })
      .mockResolvedValueOnce({
        attempts: 1,
        result: { content: 'gh ok', state: {}, success: true },
      });

    const partial = await runSingle(
      createState(),
      makeCall('lobe-creds', 'injectCredsToSandbox', { keys: ['GITHUB_TOKEN', 'SHEAF_TOKEN'] }),
    );
    expect(partial.newState.failedCredentialInjections).toBeUndefined();

    const resolvedGithub = await runSingle(
      partial.newState,
      makeCall('lobe-creds', 'injectCredsToSandbox', { keys: ['github'] }),
    );
    expect(resolvedGithub.newState.failedCredentialInjections).toBeUndefined();

    const cmd = await runSingle(
      resolvedGithub.newState,
      makeCall('lobe-cloud-sandbox', 'runCommand', { command: 'gh auth status' }),
    );
    expect(runTool).toHaveBeenCalledTimes(3);
    expect(cmd.newState.messages.at(-1)?.content).toBe('gh ok');
  });

  it('does not block commands when injectCredsToSandbox reports unsupportedInSandbox keys', async () => {
    runTool
      .mockResolvedValueOnce({
        attempts: 1,
        result: {
          content: 'Not supported in sandbox: HEADER_AUTH.',
          error: {
            message: 'Not supported in sandbox: HEADER_AUTH.',
            type: 'InjectCredentialsFailed',
          },
          state: {
            errorType: 'InjectCredentialsFailed',
            failedKeys: ['HEADER_AUTH'],
            injected: [],
            notFound: [],
            success: false,
            unsupportedInSandbox: ['HEADER_AUTH'],
          },
          success: false,
        },
      })
      .mockResolvedValueOnce({
        attempts: 1,
        result: { content: 'ran ok', state: {}, success: true },
      });

    const first = await runSingle(
      createState(),
      makeCall('lobe-creds', 'injectCredsToSandbox', { keys: ['HEADER_AUTH'] }),
    );
    expect(first.newState.failedCredentialInjections).toBeUndefined();

    const cmd = await runSingle(
      first.newState,
      makeCall('lobe-cloud-sandbox', 'runCommand', { command: 'echo hi' }),
    );
    expect(runTool).toHaveBeenCalledTimes(2);
    expect(cmd.newState.messages.at(-1)?.content).toBe('ran ok');
  });

  it('tells the model the key is unconfigured rather than to retry when a persisted ledger entry is a not-found error', async () => {
    const state = createState({
      failedCredentialInjections: {
        GITHUB_TOKEN: {
          errorType: 'InjectCredentialsFailed',
          message: 'Not found: GITHUB_TOKEN. Please configure them in Settings > Credentials.',
        },
      },
    });

    await runSingle(state, makeCall('lobe-cloud-sandbox', 'runCommand', { command: 'gh status' }));
    const blockedText = createToolMessage.mock.calls.at(-1)?.[0].content as string;
    expect(blockedText).toContain('Blocked before execution');
    expect(blockedText).toContain('not configured');
    expect(blockedText).toContain('correct key name');
    expect(blockedText).not.toContain('Retry injectCredsToSandbox');
  });
});
