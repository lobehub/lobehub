// @vitest-environment node
import { beforeEach, expect, it, vi } from 'vitest';

import { assertCurrentToolDispatch } from './toolDispatch';

const { agentPolicy, preference } = vi.hoisted(() => ({
  agentPolicy: vi.fn(),
  preference: vi.fn(),
}));

vi.mock('@/server/routers/lambda/_helpers/conversationResourceGuard', () => ({
  assertCanUseConversationTargets: vi.fn(),
}));
vi.mock('@/database/models/agent', () => ({
  AgentModel: class {
    getAgentToolPolicy = agentPolicy;
  },
}));
vi.mock('@/database/models/topic', () => ({
  TopicModel: class {
    findById = async () => ({ metadata: { conversationMode: 'agent' } });
  },
}));
vi.mock('@/database/models/workspaceUserSettings', () => ({
  WorkspaceUserSettingsModel: class {
    getPreference = preference;
  },
}));
vi.mock('@/server/services/resourcePermission', () => ({
  isResourceAuthorOrAdmin: async () => false,
}));

const call = {
  agentId: 'agent-1',
  apiName: 'runCommand',
  db: {} as never,
  expectedBinding: { agentDeviceId: 'member-device', topicDeviceId: null },
  expectedDeviceId: 'member-device',
  identifier: 'lobe-local-system',
  topicId: 'topic-1',
  userId: 'member',
  workspaceId: 'workspace-1',
};

// Only a private workspace agent's owner still routes by a personal pick; a
// public Workspace Agent has one shared target (see the last test).
beforeEach(() => {
  agentPolicy.mockResolvedValue({
    agencyConfig: { boundDeviceId: 'shared-device', executionTarget: 'none' },
    chatConfig: {},
    plugins: [],
    userId: 'member',
    visibility: 'private',
    workspaceId: 'workspace-1',
  });
  preference.mockResolvedValue({
    agentDeviceOverrides: {
      'agent-1': { boundDeviceId: 'member-device', executionTarget: 'device' },
    },
  });
});

it("dispatches a device tool on the private agent owner's own device override", async () => {
  await expect(assertCurrentToolDispatch(call)).resolves.toBeUndefined();
});

it("rejects a device tool routed by a member's stale override on a public Workspace Agent", async () => {
  agentPolicy.mockResolvedValue({
    agencyConfig: { boundDeviceId: 'shared-device', executionTarget: 'none' },
    chatConfig: {},
    plugins: [],
    userId: 'owner',
    visibility: 'public',
    workspaceId: 'workspace-1',
  });
  await expect(assertCurrentToolDispatch(call)).rejects.toThrow(/device/i);
});

it('still rejects a device tool after the member switches to another device', async () => {
  preference.mockResolvedValue({
    agentDeviceOverrides: {
      'agent-1': { boundDeviceId: 'other-device', executionTarget: 'device' },
    },
  });
  await expect(assertCurrentToolDispatch(call)).rejects.toThrow(/device/i);
});

it('gives no device verdict when the run carries no binding snapshot', async () => {
  // Without the binding the run started under, a routed device that differs
  // from the current pin cannot be told apart from routing by design (offline
  // fallback, `auto`, wake-up, mid-run pick) — comparing the two refused every
  // device call of such runs for their whole lifetime (T-15152). Server runs
  // always carry the snapshot; the device runtime still routes by the run's
  // own device.
  const { expectedBinding: _binding, ...unbound } = call;
  await expect(assertCurrentToolDispatch(unbound)).resolves.toBeUndefined();
  preference.mockResolvedValue({
    agentDeviceOverrides: {
      'agent-1': { boundDeviceId: 'other-device', executionTarget: 'device' },
    },
  });
  await expect(assertCurrentToolDispatch(unbound)).resolves.toBeUndefined();
  // Policy still applies without a snapshot.
  preference.mockResolvedValue({
    agentDeviceOverrides: { 'agent-1': { boundDeviceId: 'member-device' } },
  });
  agentPolicy.mockResolvedValue({
    agencyConfig: { boundDeviceId: 'shared-device', executionTarget: 'none' },
    chatConfig: {},
    plugins: [{ identifier: 'lobe-local-system', mode: 'disabled' }],
    userId: 'owner',
    visibility: 'public',
    workspaceId: 'workspace-1',
  });
  await expect(assertCurrentToolDispatch(unbound)).rejects.toThrow(/no longer enabled/);
});

it('dispatches the tool a builtin agent declares in code, not in its stored plugins', async () => {
  // The builtin verify agent stores no plugins and runs in custom tool mode;
  // its runtime config adds the verdict tool to every run.
  agentPolicy.mockResolvedValue({
    agencyConfig: {},
    chatConfig: { enableAgentMode: false, toolMode: 'custom' },
    plugins: [],
    slug: 'verify-agent',
    userId: 'member',
    visibility: 'private',
    workspaceId: 'workspace-1',
  });
  const verify = { ...call, apiName: 'submitVerifyResult', identifier: 'builtin-verify' };
  delete (verify as Partial<typeof call>).expectedBinding;
  delete (verify as Partial<typeof call>).expectedDeviceId;

  await expect(assertCurrentToolDispatch(verify)).resolves.toBeUndefined();
  await expect(
    assertCurrentToolDispatch({ ...verify, identifier: 'lobe-web-browsing', apiName: 'search' }),
  ).rejects.toThrow(/custom tool set/);
});
