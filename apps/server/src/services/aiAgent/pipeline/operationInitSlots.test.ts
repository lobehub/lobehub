import { describe, expect, it } from 'vitest';

import { resolveOperationInitSlots } from './operationInitSlots';

const discovery = (overrides: Record<string, unknown>) =>
  ({
    credentialFactsPromise: Promise.resolve(undefined),
    modelMediaCapabilities: {},
    toolsResult: { enabledToolIds: [] },
    ...overrides,
  }) as any;
const prep = { deviceSystemInfo: { workingDirectory: '/srv/project' } } as any;

describe('resolveOperationInitSlots — device binding', () => {
  it('binds a waking managed device to the operation', async () => {
    const slots = await resolveOperationInitSlots({
      discovery: discovery({
        executionPlan: { deviceId: 'managed-a', kind: 'device-wakeable', target: 'device' },
      }),
      initialContext: undefined as any,
      prep,
    });

    expect(slots.activeDeviceId).toBe('managed-a');
    expect(slots.deviceSystemInfo).toEqual({ workingDirectory: '/srv/project' });
  });

  it('keeps the routed device and binds nothing for an unrouted plan', async () => {
    const routed = await resolveOperationInitSlots({
      discovery: discovery({
        activeDeviceId: 'device-a',
        executionPlan: { deviceId: 'device-a', kind: 'device', target: 'device' },
      }),
      initialContext: undefined as any,
      prep,
    });
    const unrouted = await resolveOperationInitSlots({
      discovery: discovery({
        executionPlan: {
          kind: 'device-unrouted',
          reason: 'bound-device-offline',
          target: 'device',
        },
      }),
      initialContext: undefined as any,
      prep,
    });

    expect(routed.activeDeviceId).toBe('device-a');
    expect(unrouted.activeDeviceId).toBeUndefined();
  });
});

describe('resolveOperationInitSlots — granted tools', () => {
  it('records the enabled tools the agent did not configure itself', async () => {
    const slots = await resolveOperationInitSlots({
      discovery: discovery({
        configuredPluginIds: ['lobe-web-browsing'],
        toolsResult: {
          enabledToolIds: ['lobe-web-browsing', 'builtin-verify', 'builtin-self-feedback-intent'],
        },
      }),
      initialContext: undefined as any,
      prep,
    });

    expect(slots.toolSet.grantedToolIds).toEqual([
      'builtin-verify',
      'builtin-self-feedback-intent',
    ]);
  });
});

describe('resolveOperationInitSlots — no enabled tools', () => {
  it('records no granted tools when discovery reports no enabled list', async () => {
    const slots = await resolveOperationInitSlots({
      discovery: discovery({ toolsResult: {} }),
      initialContext: undefined as any,
      prep,
    });

    expect(slots.toolSet.grantedToolIds).toEqual([]);
  });
});

describe('resolveOperationInitSlots — configured connector rows', () => {
  it('does not grant the account rows of a connector the agent configured', async () => {
    const slots = await resolveOperationInitSlots({
      discovery: discovery({
        configuredPluginIds: ['github'],
        toolManifestMap: {
          'github-3f9a1c2e': { connector: { identifier: 'github' }, identifier: 'github-3f9a1c2e' },
        },
        toolsResult: { enabledToolIds: ['github-3f9a1c2e', 'builtin-verify'] },
      }),
      initialContext: undefined as any,
      prep,
    });

    expect(slots.toolSet.grantedToolIds).toEqual(['builtin-verify']);
  });
});
