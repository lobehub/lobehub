import { fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { DevicePickerOpenContext } from '../devicePickerOpen';
import HeteroDeviceSwitcher from '../HeteroDeviceSwitcher';

const state = vi.hoisted(() => ({
  agencyConfig: { executionTarget: 'sandbox' } as Record<string, unknown>,
  agentWorkspaceId: undefined as string | undefined,
  agentVisibility: undefined as 'private' | 'public' | undefined,
  clearOverride: vi.fn(),
  scopeView: {} as Record<string, unknown>,
  selectExecutionTarget: vi.fn(),
  capability: undefined as object | undefined,
  devices: [] as object[],
  goTopic: false,
  isDesktop: false,
  localSandboxEntryEnabled: false,
  revalidateCapability: vi.fn(),
  sandboxSelection: {} as Record<string, unknown>,
  selectTarget: vi.fn(),
  toTemporary: vi.fn(),
  useLocalSandboxCapability: vi.fn(),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

// The menu, open: which rows it offers and what they do is the question. The
// first `chip` is the composer's.
vi.mock('@lobehub/ui', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  Popover: ({
    children,
    content,
    open,
  }: {
    children: ReactNode;
    content: ReactNode;
    open?: boolean;
  }) => (
    <div>
      <div data-open={open} data-testid="chip">
        {children}
      </div>
      {content}
    </div>
  ),
}));

vi.mock('@lobechat/const', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  get isDesktop() {
    return state.isDesktop;
  },
}));
vi.mock('../localSandboxEntry', () => ({
  get LOCAL_SANDBOX_ENTRY_ENABLED() {
    return state.localSandboxEntryEnabled;
  },
}));

vi.mock('@/business/client/features/ManagedDeviceCreateEntry', () => ({
  default: () => <div data-testid="managed-device-create-entry" />,
}));
vi.mock('@/features/ChatInput/hooks/useChatInputResourceAccess', () => ({
  useChatInputResourceAccess: () => ({ canUseResource: true }),
}));
vi.mock('@/features/ChatInput/hooks/useLocalSandboxCapability', () => ({
  useLocalSandboxCapability: (enabled?: boolean) => {
    state.useLocalSandboxCapability(enabled);
    return { data: state.capability, mutate: state.revalidateCapability };
  },
}));
vi.mock('@/features/ChatInput/hooks/useSelectExecutionTarget', () => ({
  useClearExecutionTargetOverride: () => state.clearOverride,
  useSelectExecutionTarget: () => state.selectExecutionTarget,
}));
vi.mock('@/features/HeterogeneousAgent/ExecutionEnvironment/useExecutionScope', () => ({
  useExecutionScope: () => state.scopeView,
}));
vi.mock('@/features/DeviceManager/DeviceLoadMeter', () => ({
  default: () => null,
  useDeviceLoad: () => null,
}));
vi.mock('@/features/Workspace/useWorkspaceAwareNavigate', () => ({
  useWorkspaceAwareNavigate: () => vi.fn(),
}));
vi.mock('@/helpers/gatewayMode', () => ({ useIsGatewayModeEnabled: () => false }));
vi.mock('@/hooks/useEffectiveAgencyConfig', () => ({
  useEffectiveAgencyConfig: () => ({
    agencyConfig: state.agencyConfig,
    canDisplayExecutionTarget: true,
    canSelectExecutionTarget: true,
    isPreferenceLoading: false,
    topicDeviceUnknown: false,
    workspaceScoped: false,
  }),
}));
vi.mock('@/hooks/useLoopBinding', () => ({ useLoopBinding: () => state.goTopic }));
vi.mock('@/hooks/useLocalMachineDeviceIds', () => ({ useLocalMachineDeviceIds: () => [] }));
vi.mock('@/services/device', () => ({ deviceService: {} }));
vi.mock('@/services/electron/localFileService', () => ({ localFileService: {} }));
vi.mock('@/store/agent', () => ({
  useAgentStore: (selector: (s: object) => unknown) =>
    selector({
      agentMap: {
        'agent-1': { visibility: state.agentVisibility, workspaceId: state.agentWorkspaceId },
      },
    }),
}));
vi.mock('@/store/device', () => ({
  isDevicePresenceUnknown: () => false,
  useDeviceList: () => ({
    data: state.devices,
    error: undefined,
    isConfirmed: true,
    isValidating: false,
    mutate: vi.fn(),
  }),
}));
vi.mock('@/store/electron', () => ({
  useElectronStore: (selector: (s: object) => unknown) =>
    selector({ gatewayDeviceInfo: undefined, useFetchGatewayDeviceInfo: () => () => undefined }),
}));
vi.mock('../../hooks/useTopicId', () => ({ useTopicId: () => 'topic-1' }));
// A device group is one row here; its submenu has tests of its own.
vi.mock('../DeviceGroupSubmenu', () => ({
  default: ({ label }: { label: string }) => <div>{label}</div>,
}));
vi.mock('../useSandboxNetworkToggle', () => ({ useSandboxNetworkToggle: () => vi.fn() }));
vi.mock('../useSandboxOptions', () => ({
  useSandboxOptions: () => ({ selection: state.sandboxSelection, toTemporary: state.toTemporary }),
}));
vi.mock('../useTopicAwareTargetSelect', () => ({
  useTopicAwareTargetSelect: () => ({ selectTarget: state.selectTarget, topicDeviceId: undefined }),
}));

const SANDBOX = 'heteroAgent.executionTarget.sandbox';

beforeEach(() => {
  state.agencyConfig = { executionTarget: 'sandbox' };
  state.agentWorkspaceId = undefined;
  state.agentVisibility = undefined;
  state.clearOverride.mockReset().mockResolvedValue(true);
  state.scopeView = {
    canEditDefault: false,
    canEditSelf: false,
    hasOverride: false,
    scoped: false,
    setScope: vi.fn(),
    workspaceDefault: { target: 'sandbox' },
  };
  state.capability = undefined;
  state.devices = [];
  state.goTopic = false;
  state.isDesktop = false;
  state.localSandboxEntryEnabled = false;
  state.revalidateCapability.mockReset();
  state.sandboxSelection = {};
  state.selectTarget.mockReset().mockResolvedValue(undefined);
  state.selectExecutionTarget.mockReset().mockResolvedValue(true);
  state.toTemporary.mockReset().mockResolvedValue(undefined);
  state.useLocalSandboxCapability.mockReset();
});

// T-14791: one cloud sandbox, picked directly. The drive is gone, so the row
// opens no second level with a temporary / folder choice any more.
describe('HeteroDeviceSwitcher — cloud sandbox', () => {
  it('names only the cloud sandbox on the chip and offers it as one row', () => {
    render(<HeteroDeviceSwitcher agentId="agent-1" />);

    expect(screen.getAllByTestId('chip')[0].textContent).toBe(SANDBOX);
    expect(screen.getByTestId('cloud-sandbox-row')).toBeInTheDocument();
    expect(screen.queryByText('heteroAgent.executionTarget.persistentSandbox')).toBeNull();
    expect(screen.queryByText('heteroAgent.executionTarget.temporarySandbox')).toBeNull();
    expect(screen.queryByTestId('sandbox-group')).toBeNull();
  });

  it('marks the cloud sandbox row as free for a limited time', () => {
    render(<HeteroDeviceSwitcher agentId="agent-1" />);

    expect(screen.getByTestId('cloud-sandbox-row').textContent).toContain(
      'heteroAgent.executionTarget.sandboxFreeTag',
    );
  });

  it('selects the cloud sandbox on click without a second level', async () => {
    state.agencyConfig = { executionTarget: 'none' };
    render(<HeteroDeviceSwitcher agentId="agent-1" />);

    expect(screen.queryByText('sandboxOptions.temporary')).toBeNull();
    fireEvent.click(screen.getByTestId('cloud-sandbox-row'));
    await Promise.resolve();

    expect(state.selectTarget).toHaveBeenCalledWith('sandbox', undefined, undefined, undefined);
  });

  // A conversation bound to a folder on a retired drive is refused by the
  // server until the placement is gone; the pick is the way out, as the old
  // "Temporary" option was.
  it('clears a drive placement the conversation still carries once the sandbox is saved', async () => {
    state.agencyConfig = { executionTarget: 'none' };
    state.sandboxSelection = { workingDirectory: 'projects/demo' };
    render(<HeteroDeviceSwitcher agentId="agent-1" />);

    fireEvent.click(screen.getByTestId('cloud-sandbox-row'));
    await Promise.resolve();

    expect(state.selectTarget).toHaveBeenCalledTimes(1);
    const afterApply = state.selectTarget.mock.calls[0][3] as () => Promise<void>;
    expect(state.toTemporary).not.toHaveBeenCalled();
    await afterApply();
    expect(state.toTemporary).toHaveBeenCalledTimes(1);
  });

  it('clears the drive placement in place when the conversation already runs in the sandbox', async () => {
    state.sandboxSelection = { instanceId: 'inst-1' };
    render(<HeteroDeviceSwitcher agentId="agent-1" />);

    fireEvent.click(screen.getByTestId('cloud-sandbox-row'));
    await Promise.resolve();

    expect(state.selectTarget).not.toHaveBeenCalled();
    expect(state.toTemporary).toHaveBeenCalledTimes(1);
  });

  it('leaves a temporary conversation alone when it is already in the sandbox', async () => {
    render(<HeteroDeviceSwitcher agentId="agent-1" />);

    fireEvent.click(screen.getByTestId('cloud-sandbox-row'));
    await Promise.resolve();

    expect(state.selectTarget).not.toHaveBeenCalled();
    expect(state.toTemporary).not.toHaveBeenCalled();
  });
});

// T-14345: the first level is a plain list of titles, without section labels
// or descriptions.
describe('HeteroDeviceSwitcher — first level', () => {
  const follows = (a: Element, b: Element) =>
    !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

  beforeEach(() => {
    state.devices = [
      {
        channels: [],
        deviceId: 'd1',
        hostname: 'box',
        online: true,
        platform: 'linux',
        scope: 'personal',
      },
    ];
  });

  it('has no section labels', () => {
    render(<HeteroDeviceSwitcher agentId="agent-1" />);

    expect(screen.queryByText('heteroAgent.executionTarget.builtinGroup')).toBeNull();
    expect(screen.queryByText('heteroAgent.executionTarget.devicesGroup')).toBeNull();
  });

  it('shows the first-level rows by title only', () => {
    render(<HeteroDeviceSwitcher agentId="agent-1" />);

    expect(screen.getByText('heteroAgent.executionTarget.auto')).toBeTruthy();
    expect(screen.queryByText('heteroAgent.executionTarget.noneDesc')).toBeNull();
    expect(screen.queryByText('heteroAgent.executionTarget.autoDesc')).toBeNull();
    expect(screen.queryByText('heteroAgent.executionTarget.sandboxDesc')).toBeNull();
  });

  it('opens when the composer asks for it', () => {
    const { rerender } = render(
      <DevicePickerOpenContext value={[false, vi.fn()]}>
        <HeteroDeviceSwitcher agentId="agent-1" />
      </DevicePickerOpenContext>,
    );
    expect(screen.getAllByTestId('chip')[0].dataset.open).toBe('false');

    rerender(
      <DevicePickerOpenContext value={[true, vi.fn()]}>
        <HeteroDeviceSwitcher agentId="agent-1" />
      </DevicePickerOpenContext>,
    );
    expect(screen.getAllByTestId('chip')[0].dataset.open).toBe('true');
  });

  it('does not offer "no device" as a choice', () => {
    render(<HeteroDeviceSwitcher agentId="agent-1" />);

    expect(screen.queryByText('heteroAgent.executionTarget.none')).toBeNull();
  });

  it('reads a stored "no device" as auto instead of listing it', () => {
    state.agencyConfig = { executionTarget: 'none' };
    render(<HeteroDeviceSwitcher agentId="agent-1" />);

    expect(screen.queryByText('heteroAgent.executionTarget.none')).toBeNull();
    expect(screen.getByText('heteroAgent.executionTarget.auto')).toBeTruthy();
  });

  it('lists the cloud sandbox after auto and before the device groups', () => {
    render(<HeteroDeviceSwitcher agentId="agent-1" />);

    const auto = screen.getByText('heteroAgent.executionTarget.auto');
    const sandbox = screen.getAllByText(SANDBOX).at(-1)!;
    const devices = screen.getByText('heteroAgent.executionTarget.myDevicesGroup');
    expect(follows(auto, sandbox)).toBe(true);
    expect(follows(sandbox, devices)).toBe(true);
  });
});

// A bare "Auto" hid where the run lands: one online device, the Agent's pick
// among several, or no device at all.
describe('HeteroDeviceSwitcher — auto chip', () => {
  const device = (deviceId: string, online: boolean) => ({
    deviceId,
    friendlyName: null,
    hostname: deviceId,
    online,
    platform: 'darwin',
    scope: 'personal',
  });
  const chipText = () => screen.getAllByTestId('chip')[0].textContent;

  beforeEach(() => {
    state.agencyConfig = { executionTarget: 'auto' };
  });

  it('names the one online device the run will use', () => {
    state.devices = [device('mac-mini', true), device('old-pc', false)];
    render(<HeteroDeviceSwitcher agentId="agent-1" />);

    expect(chipText()).toBe('heteroAgent.executionTarget.autoOn');
  });

  it('says the Agent picks when several devices are online', () => {
    state.devices = [device('mac-mini', true), device('linux-box', true)];
    render(<HeteroDeviceSwitcher agentId="agent-1" />);

    expect(chipText()).toBe('heteroAgent.executionTarget.autoAgentPicks');
  });

  it('says no device is online instead of a bare Auto', () => {
    state.devices = [device('old-pc', false)];
    render(<HeteroDeviceSwitcher agentId="agent-1" />);

    expect(chipText()).toBe('heteroAgent.executionTarget.autoNoDevice');
  });

  // Its turns run behind a gateway even while Gateway Mode is off, so a stored
  // "this computer" is the bound device there.
  it.each([
    [true, 'mac-mini'],
    [false, SANDBOX],
  ])('names where "this computer" leads on the web (Go topic: %s)', (goTopic, name) => {
    state.goTopic = goTopic;
    state.agencyConfig = { boundDeviceId: 'mac-mini', executionTarget: 'local' };
    state.devices = [device('mac-mini', true)];
    render(<HeteroDeviceSwitcher agentId="agent-1" />);

    expect(chipText()).toContain(name);
  });

  // A member who picked "This computer" keeps that personal device bound when
  // switching to Auto, and the server adds it to the workspace run's pool.
  describe('workspace agent with a bound personal device', () => {
    const workspaceDevice = (deviceId: string, online: boolean) => ({
      ...device(deviceId, online),
      scope: 'workspace',
      visibility: 'public',
    });

    beforeEach(() => {
      state.agentWorkspaceId = 'ws-1';
      state.agencyConfig = { boundDeviceId: 'my-laptop', executionTarget: 'auto' };
    });

    it('names the personal device when the workspace pool has none online', () => {
      state.devices = [device('my-laptop', true), workspaceDevice('shared-box', false)];
      render(<HeteroDeviceSwitcher agentId="agent-1" />);

      expect(chipText()).toBe('heteroAgent.executionTarget.autoOn');
    });

    it('leaves the pick to the Agent when a workspace device is online too', () => {
      state.devices = [device('my-laptop', true), workspaceDevice('shared-box', true)];
      render(<HeteroDeviceSwitcher agentId="agent-1" />);

      expect(chipText()).toBe('heteroAgent.executionTarget.autoAgentPicks');
    });
  });
});

// T-14823: the desktop does not offer Local Sandbox for now. The entry is off
// by a switch, so the row comes back unchanged when it is turned on.
describe('HeteroDeviceSwitcher — local sandbox entry on desktop', () => {
  const LOCAL_SANDBOX = 'heteroAgent.executionTarget.localSandbox';
  const SET_UP = 'heteroAgent.executionTarget.localSandboxSetUp';

  beforeEach(() => {
    state.isDesktop = true;
  });

  it('hides the row, its Set up button and its network switch, and never probes', () => {
    state.capability = { available: false, canInstall: true };

    render(<HeteroDeviceSwitcher agentId="agent-1" />);

    expect(screen.queryByText(LOCAL_SANDBOX)).toBeNull();
    expect(screen.queryByText(SET_UP)).toBeNull();
    expect(screen.queryByText('heteroAgent.executionTarget.localSandboxDesc')).toBeNull();
    // Asked with `false`, the hook keys its fetch to null: nothing is probed.
    expect(state.useLocalSandboxCapability).toHaveBeenCalled();
    for (const [enabled] of state.useLocalSandboxCapability.mock.calls) expect(enabled).toBe(false);
    expect(state.revalidateCapability).not.toHaveBeenCalled();
  });

  it('keeps the cloud sandbox and this computer on offer', () => {
    render(<HeteroDeviceSwitcher agentId="agent-1" />);

    expect(screen.getByTestId('cloud-sandbox-row')).toBeInTheDocument();
    expect(screen.getByText('heteroAgent.executionTarget.local')).toBeInTheDocument();
    expect(screen.getByText('heteroAgent.executionTarget.auto')).toBeInTheDocument();
  });

  // An agent already set to the fenced local run keeps running fenced, so the
  // chip keeps saying so; only a new pick is no longer offered.
  it('still names an existing local sandbox pick on the chip', () => {
    state.agencyConfig = { executionTarget: 'local', localSandbox: true };

    render(<HeteroDeviceSwitcher agentId="agent-1" />);

    expect(screen.getAllByTestId('chip')[0].textContent).toBe(LOCAL_SANDBOX);
    expect(screen.getAllByText(LOCAL_SANDBOX)).toHaveLength(1);
  });

  it('can leave an existing local sandbox pick for plain local', () => {
    state.agencyConfig = { executionTarget: 'local', localSandbox: true };

    render(<HeteroDeviceSwitcher agentId="agent-1" />);
    fireEvent.click(screen.getByText('heteroAgent.executionTarget.local'));

    expect(state.selectTarget).toHaveBeenCalledWith('local', undefined, false, undefined);
  });

  it('offers the row again, and probes for it, once the entry is switched on', () => {
    state.localSandboxEntryEnabled = true;
    state.capability = { available: false, canInstall: true };

    render(<HeteroDeviceSwitcher agentId="agent-1" />);

    expect(screen.getByText(LOCAL_SANDBOX)).toBeInTheDocument();
    expect(screen.getByText(SET_UP)).toBeInTheDocument();
    expect(state.useLocalSandboxCapability).toHaveBeenCalledWith(true);
  });

  it('ends with the cloud machine card without rendering the no-other-devices hint', () => {
    render(<HeteroDeviceSwitcher agentId="agent-1" />);

    expect(screen.getByTestId('managed-device-create-entry')).toBeInTheDocument();
    expect(screen.queryByText('heteroAgent.executionTarget.noDevices')).toBeNull();
  });
});

describe('HeteroDeviceSwitcher — whose environment a pick changes', () => {
  const EVERYONE = 'heteroAgent.executionTarget.scope.workspace';
  const ONLY_ME = 'heteroAgent.executionTarget.scope.self';
  const ONLY_YOU = 'heteroAgent.executionTarget.onlyYou';
  const SHARED = 'heteroAgent.executionTarget.sharedNotice';
  const USE_DEFAULT = 'heteroAgent.executionTarget.useWorkspaceDefault';
  const LOCAL_BLOCKED = 'heteroAgent.executionTarget.sharedLocalUnavailable';

  const published = (view: Record<string, unknown>) => {
    state.agentWorkspaceId = 'ws-1';
    state.agentVisibility = 'public';
    state.scopeView = {
      ...state.scopeView,
      canEditDefault: true,
      canEditSelf: true,
      runSource: 'default',
      scope: 'workspace',
      scoped: true,
      ...view,
    };
  };

  it('says a pick on the workspace default reaches everyone not on Only me', () => {
    published({});

    render(<HeteroDeviceSwitcher agentId="agent-1" />);

    expect(screen.getByText(EVERYONE)).toBeTruthy();
    expect(screen.getAllByText(ONLY_ME).length).toBeGreaterThan(0);
    expect(screen.getByText(SHARED)).toBeTruthy();
    expect(screen.queryByText(USE_DEFAULT)).toBeNull();
  });

  it('marks an Only-me pick on the chip and offers the way back to the default', () => {
    published({ hasOverride: true, runSource: 'self', scope: 'self' });

    render(<HeteroDeviceSwitcher agentId="agent-1" />);

    expect(screen.getAllByTestId('chip')[0].textContent).toContain(ONLY_ME);
    expect(screen.getByText(ONLY_YOU)).toBeTruthy();
    fireEvent.click(screen.getByText(USE_DEFAULT));
    expect(state.clearOverride).toHaveBeenCalledTimes(1);
  });

  it('offers this computer only under Only me', () => {
    state.isDesktop = true;
    state.agencyConfig = { executionTarget: 'sandbox' };
    published({});
    const { unmount } = render(<HeteroDeviceSwitcher agentId="agent-1" />);
    expect(screen.getByText(LOCAL_BLOCKED)).toBeTruthy();
    unmount();

    published({ scope: 'self' });
    render(<HeteroDeviceSwitcher agentId="agent-1" />);
    expect(screen.queryByText(LOCAL_BLOCKED)).toBeNull();
  });

  it("leaves the caller's own topic alone while they edit everyone else's default", async () => {
    published({ hasOverride: true, runSource: 'self' });

    render(<HeteroDeviceSwitcher agentId="agent-1" />);
    fireEvent.click(screen.getByTestId('cloud-sandbox-row'));
    await Promise.resolve();

    expect(state.selectExecutionTarget).toHaveBeenCalledWith('sandbox', undefined);
    expect(state.selectTarget).not.toHaveBeenCalled();
    expect(state.toTemporary).not.toHaveBeenCalled();
  });

  it('checks no row under Only me until the caller has a pick of their own', () => {
    published({});
    const { unmount } = render(<HeteroDeviceSwitcher agentId="agent-1" />);
    expect(screen.getByTestId('cloud-sandbox-row').querySelector('.lucide-check')).not.toBeNull();
    unmount();

    published({ scope: 'self' });
    render(<HeteroDeviceSwitcher agentId="agent-1" />);
    expect(screen.getByTestId('cloud-sandbox-row').querySelector('.lucide-check')).toBeNull();
  });
});
