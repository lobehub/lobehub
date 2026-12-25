import type { LobeToolManifest } from '@lobechat/context-engine';
import { describe, expect, it } from 'vitest';

import {
  assertToolDispatchPolicy,
  getToolCredentialKeys,
  ToolDispatchRefusedError,
} from './dispatchPolicy';

describe('per-agent vault access', () => {
  it.each([
    ['lobe-creds', 'injectCredsToSandbox', { keys: ['allowed', 'private'] }],
    ['lobe-creds', 'requestCredsInput', { key: 'private' }],
    ['lobe-creds', 'checkDeviceCredential', { key: 'private' }],
    ['lobe-creds', 'authorizeDeviceCredential', { key: 'private' }],
    ['lobe-local-system', 'runCommand', { command: 'echo ok', credentialKey: 'private' }],
  ] as const)('checks the live policy for %s.%s', (identifier, apiName, args) => {
    const credentialKeys = getToolCredentialKeys({
      apiName,
      arguments: JSON.stringify(args),
      identifier,
    });
    const dispatch = (disabledCredentialKeys?: string[]) =>
      assertToolDispatchPolicy({
        apiName,
        chatConfig: { disabledCredentialKeys },
        credentialKeys,
        identifier,
      });
    expect(() => dispatch(['private'])).toThrow('credential is disabled');
    expect(() => dispatch(['other'])).not.toThrow();
    expect(() => dispatch()).not.toThrow();
  });

  it('ignores unrelated key arguments and leaves malformed JSON for argument validation', () => {
    expect(
      getToolCredentialKeys({ identifier: 'external', apiName: 'read', arguments: '{"key":"x"}' }),
    ).toBeUndefined();
    expect(
      getToolCredentialKeys({
        identifier: 'lobe-creds',
        apiName: 'injectCredsToSandbox',
        arguments: '{"keys":',
      }),
    ).toBeUndefined();
  });
});

it('dispatches an opted-in auto tool in a custom tool set', () => {
  expect(() =>
    assertToolDispatchPolicy({
      identifier: 'custom',
      apiName: 'run',
      chatConfig: { toolMode: 'custom' },
      plugins: [{ identifier: 'custom', mode: 'auto' }],
    }),
  ).not.toThrow();
});

it('rejects a disabled tool after an earlier declaration and normalizes legacy chat conversationMode to agent', () => {
  expect(() =>
    assertToolDispatchPolicy({
      identifier: 'search',
      apiName: 'run',
      plugins: [{ identifier: 'search', mode: 'disabled' }],
      chatConfig: { enableAgentMode: true },
    }),
  ).toThrow();
  expect(() =>
    assertToolDispatchPolicy({
      identifier: 'lobe-local-system',
      apiName: 'runCommand',
      chatConfig: { enableAgentMode: true },
      conversationMode: 'chat',
    }),
  ).not.toThrow();
});
it('rejects a removed API and permits an eligible current API', () => {
  const manifest: LobeToolManifest = {
    identifier: 'test',
    api: [{ name: 'current', description: '', parameters: {} }],
    meta: {},
    type: 'builtin',
  };
  expect(() => assertToolDispatchPolicy({ identifier: 'test', apiName: 'old', manifest })).toThrow(
    /API/i,
  );
  expect(() =>
    assertToolDispatchPolicy({ identifier: 'test', apiName: 'current', manifest }),
  ).not.toThrow();
});
it('dispatches a tool the run granted beyond a custom tool set, and still refuses a removed plugin', () => {
  // A pinned verifier in custom mode gets `builtin-verify` injected for the run only.
  const input = {
    apiName: 'submitVerdict',
    chatConfig: { toolMode: 'custom' as const },
    grantedToolIds: ['builtin-verify'],
    plugins: [{ identifier: 'lobe-web-browsing', mode: 'auto' as const }],
  };
  expect(() => assertToolDispatchPolicy({ ...input, identifier: 'builtin-verify' })).not.toThrow();
  expect(() =>
    assertToolDispatchPolicy({ ...input, grantedToolIds: undefined, identifier: 'builtin-verify' }),
  ).toThrow(/custom tool set/);
  expect(() => assertToolDispatchPolicy({ ...input, identifier: 'removed-plugin' })).toThrow(
    /custom tool set/,
  );
});

/**
 * T-15152: dispatch revalidation judged the persisted binding against the
 * device the run was ROUTED to, so every run whose routing legitimately
 * differed from the pin (offline fallback, `auto` pick, wake-up, mid-run pick)
 * refused every device call for its whole lifetime.
 */
describe('device and execution-environment revalidation', () => {
  const local = { identifier: 'lobe-local-system', apiName: 'runCommand' };
  const pinned = (topicDeviceId: string | null, agentDeviceId: string | null = null) => ({
    agentDeviceId,
    executionTarget: 'device' as const,
    topicDeviceId,
  });
  const refusal = (fn: () => void) => {
    try {
      fn();
    } catch (error) {
      return error as ToolDispatchRefusedError;
    }
    throw new Error('expected a dispatch refusal');
  };

  it('bound device offline -> cloud-sandbox fallback: device and skill calls are not refused', () => {
    // The run degraded (`activeDeviceId` undefined) while the pin still names
    // the offline device; nothing changed since the run started.
    const fallback = {
      currentBinding: pinned('offline-pc'),
      expectedBinding: pinned('offline-pc'),
      expectedDeviceId: undefined,
    };
    for (const apiName of ['runCommand', 'globFiles', 'writeFile'])
      expect(() =>
        assertToolDispatchPolicy({ ...fallback, identifier: 'lobe-local-system', apiName }),
      ).not.toThrow();
    // Exec degrades to the sandbox: builtin-skills runCommand is not device-bound.
    expect(() =>
      assertToolDispatchPolicy({
        ...fallback,
        identifier: 'builtin-skills',
        apiName: 'runCommand',
      }),
    ).not.toThrow();
    // The picker stays callable in an unrouted run.
    expect(() =>
      assertToolDispatchPolicy({
        ...fallback,
        identifier: 'lobe-remote-device',
        apiName: 'listOnlineDevices',
      }),
    ).not.toThrow();
  });

  it('device reconnects -> the next run is routed to it and its calls pass', () => {
    expect(() =>
      assertToolDispatchPolicy({
        ...local,
        currentBinding: pinned('pc'),
        expectedBinding: pinned('pc'),
        expectedDeviceId: 'pc',
      }),
    ).not.toThrow();
  });

  it('routing that differs from the pin by design is not a device change', () => {
    // `auto` picked another online device than the topic's stale stamp, a
    // mid-run activateDevice, or the agent device while the topic pins another.
    expect(() =>
      assertToolDispatchPolicy({
        ...local,
        currentBinding: pinned('stale-stamp', 'agent-pc'),
        expectedBinding: pinned('stale-stamp', 'agent-pc'),
        expectedDeviceId: 'online-pc',
      }),
    ).not.toThrow();
    // The run stamping an unbound topic with the device it is already on.
    expect(() =>
      assertToolDispatchPolicy({
        ...local,
        currentBinding: pinned('pc'),
        expectedBinding: pinned(null),
        expectedDeviceId: 'pc',
      }),
    ).not.toThrow();
    // No snapshot (client-side revalidation, old runs): no device verdict.
    expect(() => assertToolDispatchPolicy({ ...local, expectedDeviceId: 'pc' })).not.toThrow();
  });

  it('refusal 1/3 (topic binding changed) — a conversation moved to another device mid-run names both sides and the recovery', () => {
    const error = refusal(() =>
      assertToolDispatchPolicy({
        ...local,
        currentBinding: pinned('new-pc'),
        expectedBinding: pinned('old-pc'),
        expectedDeviceId: 'old-pc',
      }),
    );
    expect(error).toBeInstanceOf(ToolDispatchRefusedError);
    expect(error.reason).toBe('device_changed');
    expect(error.detail).toMatchObject({
      boundNow: 'new-pc',
      routedTo: 'old-pc',
      startedOn: 'old-pc',
    });
    expect(error.message).toMatch(/^Execution device changed after this run started/);
    expect(error.message).toContain('device old-pc');
    expect(error.message).toContain('device new-pc');
    expect(error.message).toMatch(/send a new message/);
    expect(error.message).toMatch(/device switcher/);
    // Unbinding mid-run while the run uses the old device is a change too.
    expect(
      refusal(() =>
        assertToolDispatchPolicy({
          ...local,
          currentBinding: pinned(null),
          expectedBinding: pinned('old-pc'),
          expectedDeviceId: 'old-pc',
        }),
      ).reason,
    ).toBe('device_changed');
    // A sandbox-fallback run whose conversation was moved to a device.
    expect(
      refusal(() =>
        assertToolDispatchPolicy({
          ...local,
          currentBinding: pinned('new-pc'),
          expectedBinding: pinned('offline-pc'),
          expectedDeviceId: undefined,
        }),
      ).message,
    ).toContain('no device (cloud sandbox)');
  });

  it('refusal 2/3 (execution environment disabled) — turned off mid-run refuses only calls that need an environment', () => {
    const turnedOff = {
      currentBinding: { ...pinned('pc'), executionTarget: 'none' as const },
      executionTarget: 'none' as const,
      expectedBinding: pinned('pc'),
      expectedDeviceId: 'pc',
    };
    const error = refusal(() => assertToolDispatchPolicy({ ...turnedOff, ...local }));
    expect(error.reason).toBe('execution_disabled');
    expect(error.message).toMatch(/^Execution environment is no longer enabled/);
    expect(error.message).toContain('from "device" to "none"');
    expect(error.message).toMatch(/device switcher/);
    for (const call of [
      { identifier: 'lobe-cloud-sandbox', apiName: 'runCommand' },
      { identifier: 'builtin-skills', apiName: 'execScript' },
    ])
      expect(refusal(() => assertToolDispatchPolicy({ ...turnedOff, ...call })).reason).toBe(
        'execution_disabled',
      );
    // An unset target at run start (recorded `null`, a platform default such
    // as desktop `local`) switched to an explicit `none` is a change too.
    const fromDefault = refusal(() =>
      assertToolDispatchPolicy({
        ...turnedOff,
        ...local,
        expectedBinding: { ...pinned('pc'), executionTarget: null },
      }),
    );
    expect(fromDefault.reason).toBe('execution_disabled');
    expect(fromDefault.message).toContain('from the default to "none"');
    // Reading skill content never needed an execution environment.
    for (const apiName of ['activateSkill', 'readReference'])
      expect(() =>
        assertToolDispatchPolicy({ ...turnedOff, identifier: 'builtin-skills', apiName }),
      ).not.toThrow();
  });

  it('a run that started under "none" keeps what its plan offered', () => {
    // A topic pinned to a device routes there even when the agent target is
    // `none`; and an old snapshot without a recorded target cannot tell.
    for (const expectedBinding of [
      { ...pinned('pc'), executionTarget: 'none' as const },
      { agentDeviceId: null, topicDeviceId: 'pc' },
    ])
      expect(() =>
        assertToolDispatchPolicy({
          ...local,
          currentBinding: { ...pinned('pc'), executionTarget: 'none' },
          executionTarget: 'none',
          expectedBinding,
          expectedDeviceId: 'pc',
        }),
      ).not.toThrow();
    expect(() =>
      assertToolDispatchPolicy({
        apiName: 'activateSkill',
        executionTarget: 'none',
        identifier: 'builtin-skills',
      }),
    ).not.toThrow();
  });

  it('refusal 3/3 (device changed) — the agent device of an unpinned conversation changed mid-run', () => {
    const error = refusal(() =>
      assertToolDispatchPolicy({
        identifier: 'builtin-skills',
        apiName: 'execScript',
        currentBinding: pinned(null, 'agent-new'),
        expectedBinding: pinned(null, 'agent-old'),
        expectedDeviceId: 'agent-old',
      }),
    );
    expect(error.reason).toBe('device_changed');
    expect(error.detail).toMatchObject({ boundNow: 'agent-new', startedOn: 'agent-old' });
    // The same change on a pinned conversation does not move its next run.
    expect(() =>
      assertToolDispatchPolicy({
        ...local,
        currentBinding: pinned('pc', 'agent-new'),
        expectedBinding: pinned('pc', 'agent-old'),
        expectedDeviceId: 'pc',
      }),
    ).not.toThrow();
  });

  it('the tool-policy branches keep their reasons', () => {
    expect(
      refusal(() =>
        assertToolDispatchPolicy({
          ...local,
          plugins: [{ identifier: 'lobe-local-system', mode: 'disabled' }],
        }),
      ).reason,
    ).toBe('tool_disabled');
    expect(
      refusal(() =>
        assertToolDispatchPolicy({
          ...local,
          chatConfig: { toolMode: 'custom' },
          plugins: [],
        }),
      ).reason,
    ).toBe('custom_tool_set');
  });
});

describe('a run that started before its tool was renamed', () => {
  const dispatch = (input: Partial<Parameters<typeof assertToolDispatchPolicy>[0]>) =>
    assertToolDispatchPolicy({
      apiName: 'calculate',
      chatConfig: { toolMode: 'custom' },
      identifier: 'lobe-calculator',
      ...input,
    });

  it('still matches the plugin or grant that turned the tool on', () => {
    expect(() => dispatch({ plugins: ['lobe-calculator'] })).not.toThrow();
    expect(() => dispatch({ plugins: ['builtin-calculator'] })).not.toThrow();
    expect(() => dispatch({ grantedToolIds: ['lobe-calculator'] })).not.toThrow();
    expect(() => dispatch({ plugins: ['lobe-task'] })).toThrow('outside the custom tool set');
  });

  it('is refused once the tool is disabled under its current id', () => {
    expect(() =>
      dispatch({
        chatConfig: { toolMode: 'agent' },
        plugins: [{ identifier: 'builtin-calculator', mode: 'disabled' }],
      }),
    ).toThrow('no longer enabled');
  });
});
