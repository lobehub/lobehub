import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useUserStore } from '@/store/user';

import {
  MAX_AVATAR_SIZE,
  useCreateAgentIdentityForm,
  type UseCreateAgentIdentityFormOptions,
  useCreateRuntimeMode,
} from './useCreateAgentIdentityForm';

const mocks = vi.hoisted(() => ({
  cloudHost: { state: 'hidden' } as {
    provision?: ReturnType<typeof vi.fn>;
    state: 'available' | 'hidden' | 'locked';
  },
  confirmAgentSlug: vi.fn(),
  createAgent: vi.fn(),
  gatewayDeviceId: undefined as string | undefined,
  getDeviceInfo: vi.fn(),
  isDesktop: false,
  refreshAgentConfig: vi.fn(),
  refreshAgentList: vi.fn(),
  setAgentVisibility: vi.fn(),
  updateAgentConfigById: vi.fn(),
  updateAgentMeta: vi.fn(),
  updateAgentSlug: vi.fn(),
  updateWorkspaceUserPreference: vi.fn(),
  uploadWithProgress: vi.fn(),
  workspaceId: null as string | null,
}));

vi.mock('@lobechat/const', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  get isDesktop() {
    return mocks.isDesktop;
  },
  randomAgentName: () => '小朵',
}));

vi.mock('@/business/client/hooks/useBusinessCreateAgentCloudHost', () => ({
  useBusinessCreateAgentCloudHost: () => mocks.cloudHost,
}));

vi.mock('@/business/client/hooks/useActiveWorkspaceId', () => ({
  getActiveWorkspaceId: () => mocks.workspaceId,
}));

vi.mock('@/store/electron', () => ({
  useElectronStore: {
    getState: () => ({
      gatewayDeviceInfo: mocks.gatewayDeviceId ? { deviceId: mocks.gatewayDeviceId } : undefined,
    }),
  },
}));

vi.mock('@/services/electron/gatewayConnection', () => ({
  gatewayConnectionService: { getDeviceInfo: (...args: unknown[]) => mocks.getDeviceInfo(...args) },
}));

vi.mock('@/store/home', () => {
  const state = () => ({
    refreshAgentList: mocks.refreshAgentList,
    updateAgentMeta: mocks.updateAgentMeta,
  });
  const useHomeStore = (selector: (s: unknown) => unknown) => selector(state());
  useHomeStore.getState = state;
  return { useHomeStore };
});

vi.mock('@/store/home/selectors', () => ({
  homeAgentListSelectors: { allAgents: () => [] },
}));

vi.mock('@/store/global', () => ({ useGlobalStore: { getState: () => ({}) } }));
vi.mock('@/store/global/selectors', () => ({
  globalGeneralSelectors: { currentLanguage: () => 'zh-CN' },
}));

vi.mock('@/store/file', () => ({
  useFileStore: (selector: (s: unknown) => unknown) =>
    selector({ uploadWithProgress: mocks.uploadWithProgress }),
}));

vi.mock('@/services/agent', () => ({
  agentService: {
    setAgentVisibility: (...args: unknown[]) => mocks.setAgentVisibility(...args),
    updateAgentSlug: (...args: unknown[]) => mocks.updateAgentSlug(...args),
  },
}));

vi.mock('@/store/agent', () => ({
  useAgentStore: (selector: (s: unknown) => unknown) =>
    selector({
      createAgent: mocks.createAgent,
      internal_confirmAgentSlug: mocks.confirmAgentSlug,
      internal_refreshAgentConfig: mocks.refreshAgentConfig,
      updateAgentConfigById: mocks.updateAgentConfigById,
    }),
}));

const setup = (options: Omit<UseCreateAgentIdentityFormOptions, 'onCreated'> = {}) => {
  const onCreated = vi.fn();
  const view = renderHook(() => useCreateAgentIdentityForm({ ...options, onCreated }));
  return { onCreated, ...view };
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.isDesktop = false;
  mocks.cloudHost = { state: 'hidden' };
  mocks.gatewayDeviceId = undefined;
  mocks.workspaceId = null;
  mocks.createAgent.mockResolvedValue({ agentId: 'agent-new' });
  mocks.updateAgentSlug.mockResolvedValue({ success: true });
  mocks.getDeviceInfo.mockResolvedValue(undefined);
  // The real store stays, as the cache scope the slug step reads goes through
  // it; only the member-override writer and its current bucket are replaced.
  useUserStore.setState({
    updateWorkspaceUserPreference: mocks.updateWorkspaceUserPreference,
    workspaceUserPreference: {
      agentDeviceOverrides: { 'agent-other': { executionTarget: 'sandbox' } },
    },
  });
});

describe('useCreateAgentIdentityForm', () => {
  it('starts with a drawn name and stable initial avatar persisted on submit', async () => {
    const { result } = setup();

    expect(result.current.name).toBe('小朵');
    expect(result.current.slug).toBe('');
    expect(result.current.initialAvatar).toMatch(/^agent-avatar:/);
    expect(result.current.avatar).toBe(result.current.initialAvatar);

    await act(async () => {
      await result.current.submit();
    });

    expect(mocks.createAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        config: expect.objectContaining({
          avatar: result.current.initialAvatar,
        }),
      }),
    );
  });

  it('restores the initial drawn avatar when cleared', () => {
    const { result } = setup();
    const initial = result.current.initialAvatar;

    act(() => result.current.setAvatar('🦊'));
    expect(result.current.avatar).toBe('🦊');

    act(() => result.current.setAvatar(undefined));
    expect(result.current.avatar).toBe(initial);
  });

  it('starts on auto, so an untouched form never saves an agent without a device', () => {
    const { result } = setup();

    expect(result.current.device).toBe('auto');
  });

  it('only carries explicit identity choices into a third-party runtime', () => {
    const { result } = setup();
    expect(result.current.runtimeIdentity).toEqual({
      avatar: undefined,
      name: undefined,
      title: '',
    });

    act(() => {
      result.current.setAvatar('🦊');
      result.current.setName('Ada');
      result.current.setTitle('Reviewer');
    });
    expect(result.current.runtimeIdentity).toEqual({
      avatar: '🦊',
      name: 'Ada',
      title: 'Reviewer',
    });
  });

  it('creates the agent with the whole identity and hands back its id', async () => {
    const { result, onCreated } = setup({ groupId: 'grp', visibility: 'private' });

    act(() => {
      result.current.setAvatar('🦊');
      result.current.setTitle(' Health Assistant ');
      result.current.setDescription('Tracks sleep\n');
    });
    await act(async () => {
      await result.current.submit();
    });

    expect(mocks.createAgent).toHaveBeenCalledExactlyOnceWith({
      config: {
        agencyConfig: { executionTarget: 'auto' },
        avatar: '🦊',
        description: 'Tracks sleep',
        name: '小朵',
        title: 'Health Assistant',
      },
      groupId: 'grp',
      visibility: 'private',
    });
    // An empty slug is left to the server to generate.
    expect(mocks.updateAgentSlug).not.toHaveBeenCalled();
    expect(mocks.refreshAgentList).toHaveBeenCalled();
    expect(onCreated).toHaveBeenCalledExactlyOnceWith('agent-new', { device: 'auto' });
  });

  it('creates a sandbox agent with that execution target and says so to the caller', async () => {
    const { result, onCreated } = setup();

    act(() => result.current.setDevice('sandbox'));
    await act(async () => {
      await result.current.submit();
    });

    expect(mocks.createAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        config: expect.objectContaining({ agencyConfig: { executionTarget: 'sandbox' } }),
      }),
    );
    expect(mocks.updateAgentConfigById).not.toHaveBeenCalled();
    expect(onCreated).toHaveBeenCalledExactlyOnceWith('agent-new', { device: 'sandbox' });
  });

  it('uses this computer for a personal agent by default on desktop', async () => {
    mocks.isDesktop = true;
    mocks.gatewayDeviceId = 'desk-1';
    const { result } = setup();

    await act(async () => {
      await result.current.submit();
    });

    expect(mocks.createAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        config: expect.objectContaining({
          agencyConfig: { boundDeviceId: 'desk-1', executionTarget: 'local' },
        }),
      }),
    );
    expect(mocks.updateWorkspaceUserPreference).not.toHaveBeenCalled();
  });

  it('keeps this computer out of a workspace agent and writes it to the member override', async () => {
    mocks.isDesktop = true;
    mocks.workspaceId = 'ws-1';
    mocks.getDeviceInfo.mockResolvedValue({ deviceId: 'desk-2' });
    const { result, onCreated } = setup({ visibility: 'public' });

    act(() => result.current.setDevice('local'));
    await act(async () => {
      await result.current.submit();
    });

    const created = mocks.createAgent.mock.calls[0][0];
    expect(created.config).not.toHaveProperty('agencyConfig');
    expect(mocks.updateWorkspaceUserPreference).toHaveBeenCalledExactlyOnceWith({
      agentDeviceOverrides: {
        'agent-new': { boundDeviceId: 'desk-2', executionTarget: 'local' },
        'agent-other': { executionTarget: 'sandbox' },
      },
    });
    expect(onCreated).toHaveBeenCalledExactlyOnceWith('agent-new', { device: 'local' });
  });

  it('applies a device changed while the form stayed open for a rejected slug', async () => {
    mocks.updateAgentSlug
      .mockResolvedValueOnce({ reason: 'taken', success: false })
      .mockResolvedValueOnce({ success: true });
    const { result, onCreated } = setup();

    act(() => result.current.setSlug('taken'));
    await act(async () => {
      await result.current.submit();
    });
    expect(onCreated).not.toHaveBeenCalled();

    act(() => {
      result.current.setSlug('free');
      result.current.setDevice('sandbox');
    });
    await act(async () => {
      await result.current.submit();
    });

    expect(mocks.createAgent).toHaveBeenCalledOnce();
    expect(mocks.updateAgentConfigById).toHaveBeenCalledExactlyOnceWith(
      'agent-new',
      { agencyConfig: { executionTarget: 'sandbox' } },
      { rethrow: true },
    );
    expect(onCreated).toHaveBeenCalledExactlyOnceWith('agent-new', { device: 'sandbox' });
  });

  it('applies a custom slug to the created agent, normalized to lowercase', async () => {
    const { result, onCreated } = setup();

    act(() => result.current.setSlug('My-Agent'));
    await act(async () => {
      await result.current.submit();
    });

    expect(mocks.updateAgentSlug).toHaveBeenCalledExactlyOnceWith('agent-new', 'my-agent');
    expect(mocks.confirmAgentSlug).toHaveBeenCalledWith('agent-new', 'my-agent', {
      scope: expect.any(String),
    });
    expect(mocks.refreshAgentConfig).toHaveBeenCalledWith('agent-new');
    expect(onCreated).toHaveBeenCalledWith('agent-new', { device: 'auto' });
  });

  it('keeps the form open on a rejected slug and does not create a second agent on retry', async () => {
    mocks.updateAgentSlug.mockResolvedValueOnce({ reason: 'taken', success: false });
    const { result, onCreated } = setup();

    act(() => result.current.setSlug('taken'));
    await act(async () => {
      await result.current.submit();
    });

    expect(result.current.error).toBe('settingAgent.slug.error.taken');
    expect(onCreated).not.toHaveBeenCalled();

    act(() => {
      result.current.setSlug('free');
      result.current.setName('小艾');
    });
    expect(result.current.error).toBeUndefined();
    await act(async () => {
      await result.current.submit();
    });

    expect(mocks.createAgent).toHaveBeenCalledOnce();
    expect(mocks.updateAgentMeta).toHaveBeenCalledExactlyOnceWith('agent-new', {
      avatar: result.current.initialAvatar,
      description: '',
      name: '小艾',
      title: '',
    });
    expect(mocks.updateAgentSlug).toHaveBeenLastCalledWith('agent-new', 'free');
    expect(onCreated).toHaveBeenCalledExactlyOnceWith('agent-new', { device: 'auto' });
  });

  it('applies a visibility changed while the form stayed open for a rejected slug', async () => {
    mocks.updateAgentSlug
      .mockResolvedValueOnce({ reason: 'taken', success: false })
      .mockResolvedValueOnce({ success: true });
    let visibility: 'private' | 'public' = 'public';
    const onCreated = vi.fn();
    const { result, rerender } = renderHook(() =>
      useCreateAgentIdentityForm({ onCreated, visibility }),
    );

    act(() => result.current.setSlug('taken'));
    await act(async () => {
      await result.current.submit();
    });
    expect(mocks.createAgent).toHaveBeenCalledWith(
      expect.objectContaining({ visibility: 'public' }),
    );

    visibility = 'private';
    rerender();
    act(() => result.current.setSlug('free'));
    await act(async () => {
      await result.current.submit();
    });

    expect(mocks.createAgent).toHaveBeenCalledTimes(1);
    expect(mocks.setAgentVisibility).toHaveBeenCalledWith('agent-new', 'private');
    expect(onCreated).toHaveBeenCalledWith('agent-new', { device: 'auto' });
  });

  it('shows a reason instead of closing when the create fails', async () => {
    mocks.createAgent.mockRejectedValueOnce(new Error('boom'));
    const { result, onCreated } = setup();

    await act(async () => {
      await result.current.submit();
    });

    expect(result.current.error).toBe('settingAgent.identity.createFailed');
    expect(result.current.saving).toBe(false);
    expect(onCreated).not.toHaveBeenCalled();
  });

  it('uses the uploaded image as the avatar', async () => {
    mocks.uploadWithProgress.mockResolvedValue({ url: 'https://cdn/avatar.png' });
    const { result } = setup();

    await act(async () => {
      await result.current.uploadAvatar(new File(['x'], 'a.png', { type: 'image/png' }));
    });

    expect(result.current.avatar).toBe('https://cdn/avatar.png');
    expect(result.current.uploading).toBe(false);
  });

  it('reports a failed upload and keeps the previous avatar', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.uploadWithProgress.mockRejectedValueOnce(new Error('network'));
    mocks.uploadWithProgress.mockResolvedValueOnce(undefined);
    const { result } = setup();
    const file = new File(['x'], 'a.png', { type: 'image/png' });

    const outcomes: unknown[] = [];
    await act(async () => {
      outcomes.push(await result.current.uploadAvatar(file));
      outcomes.push(await result.current.uploadAvatar(file));
    });

    expect(outcomes).toEqual(['failed', 'failed']);
    expect(result.current.avatar).toBe(result.current.initialAvatar);
    expect(result.current.uploading).toBe(false);
  });

  it('refuses an image over the upload limit without uploading it', async () => {
    const { result } = setup();
    const file = new File([new Uint8Array(MAX_AVATAR_SIZE + 1)], 'big.png');

    let outcome: unknown;
    await act(async () => {
      outcome = await result.current.uploadAvatar(file);
    });

    expect(outcome).toBe('tooLarge');
    expect(mocks.uploadWithProgress).not.toHaveBeenCalled();
    expect(result.current.avatar).toBe(result.current.initialAvatar);
  });
});

describe('useCreateAgentIdentityForm cloud host', () => {
  it('creates the agent on auto, then binds the host the deployment provisions for it', async () => {
    const provision = vi.fn().mockResolvedValue('dev-cloud');
    mocks.cloudHost = { provision, state: 'available' };
    const { result, onCreated } = setup({ visibility: 'public' });

    act(() => result.current.setDevice('cloudHost'));
    await act(async () => {
      await result.current.submit();
    });

    // Chat-only until the host exists: an unset target would fall back to a machine.
    const created = mocks.createAgent.mock.calls[0][0] as { config: Record<string, unknown> };
    expect(created.config.agencyConfig).toEqual({ executionTarget: 'auto' });
    expect(provision).toHaveBeenCalledExactlyOnceWith({
      agentId: 'agent-new',
      name: result.current.name,
      visibility: 'public',
    });
    expect(mocks.updateAgentConfigById).toHaveBeenCalledWith(
      'agent-new',
      { agencyConfig: { boundDeviceId: 'dev-cloud', executionTarget: 'device' } },
      { rethrow: true },
    );
    expect(onCreated).toHaveBeenCalledExactlyOnceWith('agent-new', { device: 'cloudHost' });
  });

  it('retries only the bind after it failed, never asking for a second host', async () => {
    const provision = vi.fn().mockResolvedValue('dev-cloud');
    mocks.cloudHost = { provision, state: 'available' };
    mocks.updateAgentConfigById.mockRejectedValueOnce(new Error('offline'));
    const { result, onCreated } = setup();

    act(() => result.current.setDevice('cloudHost'));
    await act(async () => {
      await result.current.submit();
    });
    expect(result.current.error).toBeTruthy();
    expect(onCreated).not.toHaveBeenCalled();

    await act(async () => {
      await result.current.submit();
    });

    expect(mocks.createAgent).toHaveBeenCalledTimes(1);
    expect(provision).toHaveBeenCalledTimes(1);
    expect(mocks.updateAgentConfigById).toHaveBeenCalledTimes(2);
    expect(onCreated).toHaveBeenCalledExactlyOnceWith('agent-new', { device: 'cloudHost' });
  });

  it('leaves the agent on auto when the user leaves the provisioning without a host', async () => {
    mocks.cloudHost = { provision: vi.fn().mockResolvedValue(undefined), state: 'available' };
    const { result, onCreated } = setup();

    act(() => result.current.setDevice('cloudHost'));
    await act(async () => {
      await result.current.submit();
    });

    expect(mocks.updateAgentConfigById).not.toHaveBeenCalled();
    expect(onCreated).toHaveBeenCalledExactlyOnceWith('agent-new', { device: 'auto' });
  });

  it('binds a pre-existing device directly on create without provisioning a second cloud host', async () => {
    const provision = vi.fn();
    mocks.cloudHost = { provision, state: 'available' };
    const { result, onCreated } = setup({
      boundDevice: {
        deviceId: 'dev-existing-cloud',
        displayName: 'My Cloud Box',
        isCloud: true,
      },
    });

    await act(async () => {
      await result.current.submit();
    });

    const created = mocks.createAgent.mock.calls[0][0] as { config: Record<string, unknown> };
    expect(created.config.agencyConfig).toEqual({
      boundDeviceId: 'dev-existing-cloud',
      executionTarget: 'device',
    });
    expect(provision).not.toHaveBeenCalled();
    expect(mocks.updateAgentConfigById).not.toHaveBeenCalled();
    expect(onCreated).toHaveBeenCalledExactlyOnceWith('agent-new', { device: 'device' });
  });

  it('keeps a private prebound workspace device out of a public workspace agent shared config', async () => {
    mocks.workspaceId = 'ws-1';
    const { result, onCreated } = setup({
      boundDevice: {
        deviceId: 'dev-private-cloud',
        displayName: 'Private Box',
        isCloud: true,
        visibility: 'private',
      },
      visibility: 'public',
    });

    await act(async () => {
      await result.current.submit();
    });

    const created = mocks.createAgent.mock.calls[0][0] as { config: Record<string, unknown> };
    expect(created.config).not.toHaveProperty('agencyConfig');
    expect(mocks.updateWorkspaceUserPreference).toHaveBeenCalledExactlyOnceWith({
      agentDeviceOverrides: {
        'agent-new': { boundDeviceId: 'dev-private-cloud', executionTarget: 'device' },
        'agent-other': { executionTarget: 'sandbox' },
      },
    });
    expect(onCreated).toHaveBeenCalledExactlyOnceWith('agent-new', { device: 'device' });
  });
});

describe('useCreateRuntimeMode', () => {
  it('locks mode switching while third-party runtime creation is pending', () => {
    const onModeChange = vi.fn();
    const { result } = renderHook(() => useCreateRuntimeMode(onModeChange));

    act(() => result.current.setRuntimeMode(true));
    expect(result.current.pickingRuntime).toBe(true);
    expect(onModeChange).toHaveBeenLastCalledWith('runtime');

    act(() => result.current.setRuntimeCreating(true));
    act(() => result.current.setRuntimeMode(false));
    expect(result.current.pickingRuntime).toBe(true);
    expect(onModeChange).toHaveBeenCalledTimes(1);

    act(() => result.current.setRuntimeCreating(false));
    act(() => result.current.setRuntimeMode(false));
    expect(result.current.pickingRuntime).toBe(false);
    expect(onModeChange).toHaveBeenLastCalledWith('create');
  });
});
