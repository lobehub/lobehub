'use client';

import { isDesktop } from '@lobechat/const';
import { HETEROGENEOUS_TYPE_LABELS } from '@lobechat/heterogeneous-agents';
import type { DeviceExecutionTarget, DeviceListItem } from '@lobechat/types';
import { agentDisplayName, isManagedCloudDevice } from '@lobechat/types';
import { Button, Flexbox, Icon, Popover, Tag, toast, Tooltip } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import {
  ChevronDownIcon,
  ExternalLinkIcon,
  InfoIcon,
  MonitorDownIcon,
  SettingsIcon,
  ShieldCheckIcon,
} from 'lucide-react';
import { memo, type ReactNode, useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import ManagedDeviceCreateEntry from '@/business/client/features/ManagedDeviceCreateEntry';
import { useHeteroDeviceBrainHint } from '@/business/client/heteroQuota/useHeteroDeviceBrainHint';
import InstantSwitch from '@/components/InstantSwitch';
import { ICON_SIZE } from '@/const/iconSize';
import { DOWNLOAD_URL } from '@/const/url';
import { useChatInputResourceAccess } from '@/features/ChatInput/hooks/useChatInputResourceAccess';
import { useLocalSandboxCapability } from '@/features/ChatInput/hooks/useLocalSandboxCapability';
import {
  useClearExecutionTargetOverride,
  useSelectExecutionTarget,
} from '@/features/ChatInput/hooks/useSelectExecutionTarget';
import { resolveAgentManagedDeviceVisibility } from '@/features/DeviceManager/BindAgent';
import DeviceLoadMeter, { useDeviceLoad } from '@/features/DeviceManager/DeviceLoadMeter';
import {
  devicePoolForAgent,
  ExecutionTargetIcon,
  findOwnWorkspaceDevice,
  groupExecutionTargetDevices,
} from '@/features/ExecutionTargetPicker';
import { getPrivateDeviceBlock } from '@/features/HeterogeneousAgent/ExecutionEnvironment/heteroTargetSelection';
import { useExecutionScope } from '@/features/HeterogeneousAgent/ExecutionEnvironment/useExecutionScope';
import { useAgentManagementAccess } from '@/features/ResourcePermission/useAgentManagementAccess';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import {
  isExecutionTargetUnselected,
  isHeterogeneousSandboxExecutionAvailable,
  isLocalSandboxEnabled,
  resolveExecutionTarget,
} from '@/helpers/executionTarget';
import { useIsGatewayModeEnabled } from '@/helpers/gatewayMode';
import { useEffectiveAgencyConfig } from '@/hooks/useEffectiveAgencyConfig';
import { useLocalMachineDeviceIds } from '@/hooks/useLocalMachineDeviceIds';
import { useTurnBinding } from '@/hooks/useTurnBinding';
import { deviceService } from '@/services/device';
import { localFileService } from '@/services/electron/localFileService';
import { useAgentStore } from '@/store/agent';
import { useDeviceList } from '@/store/device';
import { useElectronStore } from '@/store/electron';
import { densityTokens } from '@/styles/density.stylex';

import { useTopicId } from '../hooks/useTopicId';
import { formatLockedControlTooltip } from '../utils/lockedControlTooltip';
import { autoDispatchPool, summarizeAutoTarget } from './autoTargetSummary';
import DeviceGroupSubmenu from './DeviceGroupSubmenu';
import DeviceOptionRow from './DeviceOptionRow';
import { useDevicePickerOpen } from './devicePickerOpen';
import { getDevicePoolStatus } from './devicePoolStatus';
import { type DeviceSwitcherPlacement } from './deviceSwitcherPlacement';
import ExecutionScopeSwitch from './ExecutionScopeSwitch';
import { LOCAL_SANDBOX_ENTRY_ENABLED } from './localSandboxEntry';
import OptionRow from './OptionRow';
import { reconnectDevice } from './reconnectDevice';
import { showManagedDeviceWakeError } from './showManagedDeviceWakeError';
import { isThisComputerDevice, splitThisComputerDevices } from './thisComputerDevices';
import { useSandboxNetworkToggle } from './useSandboxNetworkToggle';
import { useSandboxOptions } from './useSandboxOptions';
import { isPersistentSelection } from './useSandboxPlacement';
import { useTopicAwareTargetSelect } from './useTopicAwareTargetSelect';

const styles = stylex.create({
  button: {
    cursor: 'pointer',
    display: 'flex',
    flex: 'none',
    gap: '6px',
    alignItems: 'center',
    paddingBlock: '2px',
    paddingInline: '4px',
    borderRadius: '4px',
    fontSize: '12px',
    color: { 'default': cssVar.colorTextSecondary, ':hover': cssVar.colorText },
    whiteSpace: 'nowrap',
    transition: 'color 0.2s, background-color 0.2s',
    backgroundColor: { 'default': null, ':hover': cssVar.colorFillTertiary },
    backgroundImage: { 'default': null, ':hover': 'none' },
  },
  buttonLabel: {
    overflow: 'hidden',
    // Room for "Auto · <device>" before a long machine name truncates.
    maxWidth: '160px',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  buttonReadonly: {
    cursor: 'default',
    color: { 'default': null, ':hover': cssVar.colorTextSecondary },
    backgroundColor: { 'default': null, ':hover': 'transparent' },
    backgroundImage: { 'default': null, ':hover': 'none' },
  },
  desc: {
    display: 'flex',
    gap: '6px',
    alignItems: 'center',
    fontSize: '11px',
    color: cssVar.colorTextDescription,
  },
  extraInfo: {
    cursor: 'help',
    display: 'flex',
    alignItems: 'center',
    color: { 'default': cssVar.colorTextQuaternary, ':hover': cssVar.colorTextSecondary },
    transition: 'color 0.2s',
  },
  empty: {
    paddingBlock: densityTokens['--lobe-density-space-sm'],
    paddingInline: '8px',
    fontSize: '12px',
    color: cssVar.colorTextQuaternary,
  },
  downloadCard: {
    cursor: 'pointer',
    display: 'flex',
    gap: '8px',
    alignItems: 'center',
    paddingBlock: densityTokens['--lobe-density-space-xs'],
    paddingInline: '8px',
    borderRadius: cssVar.borderRadius,
    textDecoration: 'none',
    transition: 'background-color 0.2s',
    backgroundColor: { 'default': null, ':hover': cssVar.colorFillTertiary },
    backgroundImage: { 'default': null, ':hover': 'none' },
  },
  downloadCardArrow: { flex: 'none', marginInlineStart: 'auto', color: cssVar.colorTextQuaternary },
  optionIcon: {
    display: 'flex',
    flex: 'none',
    alignItems: 'center',
    justifyContent: 'center',
    width: '16px',
    height: '16px',
    color: cssVar.colorText,
  },
  optionMeta: { display: 'flex', flex: '1', flexDirection: 'column', gap: '1px', minWidth: '0' },
  optionTitle: {
    overflow: 'hidden',
    fontSize: '13px',
    fontWeight: 500,
    color: cssVar.colorText,
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  header: {
    display: 'flex',
    gap: '6px',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingBlock: densityTokens['--lobe-density-space2xs'],
    paddingInline: '8px',
  },
  headerInfo: {
    cursor: 'help',
    color: { 'default': cssVar.colorTextQuaternary, ':hover': cssVar.colorTextSecondary },
    transition: 'color 0.2s',
  },
  headerLink: {
    display: 'flex',
    gap: '4px',
    alignItems: 'center',
    fontSize: '11px',
    color: { 'default': cssVar.colorTextQuaternary, ':hover': cssVar.colorPrimary },
    textDecoration: 'none',
    transition: 'color 0.2s',
  },
  headerTitle: { fontSize: '12px', fontWeight: 500, color: cssVar.colorTextTertiary },
  manageButton: {
    cursor: 'pointer',
    display: 'flex',
    gap: '4px',
    alignItems: 'center',
    padding: '0',
    borderStyle: 'none',
    fontSize: '11px',
    color: { 'default': cssVar.colorTextQuaternary, ':hover': cssVar.colorPrimary },
    backgroundColor: 'transparent',
    backgroundImage: 'none',
    transition: 'color 0.2s',
  },
});

interface HeteroDeviceSwitcherProps {
  agentId: string;
  /** Where the menu opens; above the chip by default, as under a chat input. */
  placement?: DeviceSwitcherPlacement;
}

const HeteroDeviceSwitcher = memo<HeteroDeviceSwitcherProps>(({ agentId, placement }) => {
  const { t } = useTranslation(['chat', 'setting', 'device']);
  const [open, setOpen] = useDevicePickerOpen();
  const navigate = useWorkspaceAwareNavigate();
  const { canUseResource } = useChatInputResourceAccess();

  // This composer's conversation (see `useTopicId`): a side-by-side pane must
  // resolve, and re-pin, its own topic rather than the main column's.
  const topicId = useTopicId();
  const agentWorkspaceId = useAgentStore((s) => s.agentMap[agentId]?.workspaceId);
  const isWorkspaceAgent = Boolean(agentWorkspaceId);
  const agentVisibility = useAgentStore((s) => s.agentMap[agentId]?.visibility);
  const agentDefaultDeviceName = useAgentStore((s) =>
    s.agentMap[agentId] ? agentDisplayName(s.agentMap[agentId], '') || undefined : undefined,
  );
  // The stored (shared) policy, not the effective one: the effective config
  // drops the policy for a private Agent's owner, for whom it is dormant.
  const sharedSelectionPolicy = useAgentStore(
    (s) => s.agentMap[agentId]?.agencyConfig?.executionTargetSelectionPolicy,
  );
  const { canManageAgent } = useAgentManagementAccess(agentId);
  const scopeView = useExecutionScope(agentId);
  const pickScope = scopeView.scoped ? scopeView.scope : undefined;
  // Editing everyone else's default while on an own pick: the caller's open
  // topic and folders stay where they are.
  const editsOthersDefault = pickScope === 'workspace' && scopeView.hasOverride;
  const createManagedVisibility = resolveAgentManagedDeviceVisibility({
    agentVisibility,
    canManageAgent,
    isWorkspaceAgent,
    scope: pickScope,
  });

  // Shared config merged with the caller's per-agent override —
  // the hook eagerly fetches the `workspaceUserSettings` bucket on mount so
  // what the picker shows and what dispatch will actually do always agree.
  const {
    agencyConfig,
    canDisplayExecutionTarget,
    canSelectExecutionTarget,
    isPreferenceLoading: isWorkspacePreferenceLoading,
    topicDeviceUnknown,
    workspaceScoped,
  } = useEffectiveAgencyConfig(agentId, { topicId });
  const canShowExecutionTarget = canUseResource && canDisplayExecutionTarget;
  const canShowExecutionTargetSelector = canShowExecutionTarget && canSelectExecutionTarget;

  const heteroType = agencyConfig?.heterogeneousProvider?.type;
  const boundDeviceId = agencyConfig?.boundDeviceId;

  // Heterogeneous agents bring their own toolchain and must execute somewhere, so `'none'`
  // (plain chat, no execution environment) isn't a valid target for them: hide
  // the option and never fall back to / honour a stale stored `'none'`.
  const isHetero = !!heteroType;
  const supportsSandbox = isHeterogeneousSandboxExecutionAvailable(heteroType);

  // The device replica, partitioned by workspace: a reload paints the persisted
  // list first, so the chip names the bound device instead of "Unknown device".
  const {
    data: devices,
    error: deviceListError,
    isConfirmed: isDeviceListConfirmed,
    isValidating: isDeviceListValidating,
    mutate: refreshDevices,
  } = useDeviceList();

  // The current machine's own gateway deviceId (desktop only): what a `local`
  // pick resolves to, so the topic tag can tell whether this topic runs here.
  useElectronStore((s) => s.useFetchGatewayDeviceInfo)();
  const gatewayDeviceInfo = useElectronStore((s) => s.gatewayDeviceInfo);
  const currentDeviceId = isDesktop ? gatewayDeviceInfo?.deviceId : undefined;
  // Both ids this machine holds — personal, and its row in the active
  // workspace — so the workspace row reads as this machine too.
  const localMachineDeviceIds = useLocalMachineDeviceIds();
  const [reconnectingDeviceId, setReconnectingDeviceId] = useState<string>();

  const handleReconnectDevice = useCallback(
    async (device: DeviceListItem) => {
      const managed = isManagedCloudDevice(device);
      setReconnectingDeviceId(device.deviceId);
      try {
        // A connected device's deep link crosses browser → desktop → gateway →
        // server, and a woken managed device needs time to start, so poll the
        // device list instead of making the user close and reopen the picker.
        const outcome = await reconnectDevice(
          device,
          { isCurrentMachine: isDesktop && localMachineDeviceIds.includes(device.deviceId) },
          {
            connectGateway: () => useElectronStore.getState().connectGateway(),
            openDeepLink: (url) => {
              window.location.href = url;
            },
            refreshDevices,
            wakeManagedDevice: (input) => deviceService.wakeManagedDevice(input),
          },
        );
        if (outcome === 'failed') toast.error(t('heteroAgent.executionTarget.reconnectFailed'));
        if (outcome === 'starting') toast.info(t('heteroAgent.executionTarget.wakeStarting'));
      } catch (error) {
        console.error('Device reconnect failed:', error);
        if (managed) showManagedDeviceWakeError(error, t, navigate);
        else toast.error(t('heteroAgent.executionTarget.reconnectFailed'));
      } finally {
        setReconnectingDeviceId(undefined);
      }
    },
    [localMachineDeviceIds, navigate, refreshDevices, t],
  );

  // A member's explicit target override may resolve `local`; without one the
  // raw shared fallback stays workspace-scoped so a legacy `local` value keeps
  // routing to its bound workspace device rather than this member's desktop.
  const gatewayModeEnabled = useIsGatewayModeEnabled(agentId);
  // A Go turn always runs behind a gateway.
  const deviceRoutingAvailable = useTurnBinding(agentId, topicId) || gatewayModeEnabled;
  // This machine's own row in a workspace agent's pool. Once it exists, "run on
  // this machine" goes through the gateway on that row — which Tasks and other
  // surfaces can resolve — rather than the in-app `local` path. Only when the
  // agent routes through the gateway at all.
  const ownWorkspaceDevice =
    isDesktop && isWorkspaceAgent && isDeviceListConfirmed && deviceRoutingAvailable
      ? findOwnWorkspaceDevice(devices, localMachineDeviceIds)
      : undefined;
  const executionTarget = resolveExecutionTarget(agencyConfig, {
    clientExecutionAvailable: isDesktop,
    deviceRoutingAvailable,
    isHetero,
    workspaceScoped,
  });
  // A read-only member receives the safe target type, and `boundDeviceId` only
  // when it is a public device of the workspace.
  // Use the stored type for the summary so a fixed, bound `local` target is
  // described as a workspace device instead of being client-coerced to sandbox.
  const chipExecutionTarget = canShowExecutionTargetSelector
    ? executionTarget
    : (agencyConfig?.executionTarget ?? executionTarget);

  // Nothing stored means nothing chosen for a hetero agent: the desktop's
  // `local` fallback is not a pick, and the chat input blocks sending until
  // there is one. Never write a default in on the user's behalf — a persisted
  // guess outlives this window and routes channel and task runs to this
  // machine. A plain agent's `local` is its real desktop default.
  const targetUnselected = isHetero && isExecutionTargetUnselected(agencyConfig, executionTarget);

  // Device-only CLIs cannot fall back to the cloud sandbox, and an unselected
  // target has nothing to run on yet. Open the picker once so either case is
  // an explicit setup prompt rather than a disabled-but-active row.
  useEffect(() => {
    if (!canShowExecutionTargetSelector) return;
    if (isWorkspacePreferenceLoading) return;
    const deviceOnlyMissing = !supportsSandbox && executionTarget === 'none';
    if (!deviceOnlyMissing && !targetUnselected) return;
    setOpen(true);
  }, [
    canShowExecutionTargetSelector,
    executionTarget,
    isWorkspacePreferenceLoading,
    setOpen,
    supportsSandbox,
    targetUnselected,
  ]);

  // The sandbox is a modifier on `local`, not a target of its own, so the two
  // local rows differ only by this flag. Reading it through the same helper the
  // server and the desktop runner use keeps the checkmark honest: it lights up
  // exactly when a command would actually be fenced.
  const localSandboxEnabled = isLocalSandboxEnabled(agencyConfig, executionTarget);
  const localSandboxNetwork = agencyConfig?.localSandboxNetwork === true;
  // The entry can be switched off as a whole (T-14823). Hidden, it is not
  // probed either: the capability only ever decides how that row looks.
  const showLocalSandboxRow = isDesktop && LOCAL_SANDBOX_ENTRY_ENABLED;
  const { data: sandboxCapability, mutate: revalidateSandboxCapability } =
    useLocalSandboxCapability(showLocalSandboxRow);
  const canUseLocalSandbox = sandboxCapability?.available === true;

  // The desktop downgrades its own verdict when a fence fails to establish (the
  // cheap probe can't see that far), so re-ask each time the picker opens
  // instead of showing a stale "available" for the rest of the session.
  useEffect(() => {
    if (!showLocalSandboxRow || !open) return;
    void revalidateSandboxCapability();
  }, [open, revalidateSandboxCapability, showLocalSandboxRow]);

  const selectExecutionTarget = useSelectExecutionTarget(agentId, { scope: pickScope });
  const clearExecutionTargetOverride = useClearExecutionTargetOverride(agentId);
  const { selectTarget, topicDeviceId } = useTopicAwareTargetSelect({
    agentId,
    currentDeviceId,
    devices,
    selectExecutionTarget,
    topicId,
  });

  const handleSelect = useCallback(
    async (
      target: DeviceExecutionTarget,
      deviceId?: string,
      localSandbox?: boolean,
      afterApply?: () => Promise<void>,
    ) => {
      setOpen(false);
      if (editsOthersDefault) {
        await selectExecutionTarget(target, deviceId);
        return;
      }
      await selectTarget(target, deviceId, localSandbox, afterApply);
    },
    [editsOthersDefault, selectExecutionTarget, selectTarget, setOpen],
  );

  // The drive is gone, so the cloud sandbox is always temporary — but a
  // conversation can still carry a folder or an environment directory it was
  // bound to on a retired drive, and the server refuses to run it there. The
  // pick clears that placement, as the old "Temporary" option did, so the
  // conversation continues in a temporary sandbox. Only read while the menu
  // could act on it.
  const { selection: sandboxSelection, toTemporary } = useSandboxOptions(agentId, {
    enabled: supportsSandbox && (open || executionTarget === 'sandbox'),
    topicId,
  });
  const handleSelectSandbox = async () => {
    const clearPlacement = isPersistentSelection(sandboxSelection) ? toTemporary : undefined;
    try {
      if (executionTarget === 'sandbox' && !editsOthersDefault) {
        setOpen(false);
        await clearPlacement?.();
        return;
      }
      await handleSelect('sandbox', undefined, undefined, clearPlacement);
    } catch {
      toast.error(t('workingDirectory.drive.pickFailed', { ns: 'device' }));
    }
  };

  // Setting up the backend raises an elevation prompt and creates a dedicated
  // OS account, so it only ever happens on this explicit click. The popover
  // stays open throughout — the user came here to pick an environment, and the
  // row turning usable is the answer to what they clicked.
  const [isInstallingSandbox, setIsInstallingSandbox] = useState(false);
  const handleInstallSandbox = useCallback(async () => {
    setIsInstallingSandbox(true);
    try {
      const result = await localFileService.installSandbox();
      // The IPC already re-probed, so trust its verdict rather than firing
      // another round-trip. A cancelled prompt lands here too, with the
      // unchanged capability — nothing to report, the user just said no.
      await revalidateSandboxCapability(result.capability, { revalidate: false });
    } finally {
      setIsInstallingSandbox(false);
    }
  }, [revalidateSandboxCapability]);

  // Toggling the network does NOT change which environment is selected — same
  // dormant semantics the sandbox flag itself has when another environment is
  // active, so the popover stays open and nothing is switched behind the user.
  // Saved on the unpinned default, never the open topic's machine.
  const handleToggleSandboxNetwork = useSandboxNetworkToggle({
    agentId,
    deviceRoutingAvailable,
    isHetero,
    selectExecutionTarget,
  });

  const boundDevice =
    canShowExecutionTargetSelector && executionTarget === 'device'
      ? devices?.find((d) => d.deviceId === boundDeviceId)
      : undefined;
  // Only a picked remote device; the local machine is the one already in front of the user.
  const load = useDeviceLoad(topicDeviceUnknown ? undefined : boundDevice);
  const brainHint = useHeteroDeviceBrainHint({
    activeDeviceId: executionTarget === 'device' ? boundDeviceId : undefined,
    agentId,
    enabled: canShowExecutionTarget && isHetero && heteroType === 'claude-code',
    executionTarget,
    providerType: heteroType,
  });

  if (!canShowExecutionTarget) return null;

  // The picker splits by whether the caller is inside a workspace agent:
  // - **Personal agent** — flat list of the caller's personal-scope devices
  //   only; never `scope: 'workspace'` rows (no workspace context here).
  // - **Workspace agent** — `Private` / `Workspace` groups by workspace-scope
  //   visibility, dropping `scope: 'personal'`: personal devices run under a
  //   different identity (`sha256(machineUUID + userId)` vs
  //   `sha256(machineUUID + workspace:<id>)`), and the `local` chip already
  //   covers "run on my machine" as a per-user override.
  //
  // Naming — Personal is reserved for the account-tier concept; workspace
  // groupings say Private/Workspace (私人/工作区) instead.
  //
  // On desktop this machine's own rows leave those lists for the "This
  // computer" entry at the top: picking it should feel like running here, not
  // choosing one remote among many.
  const { otherDevices, thisComputerDevices } = splitThisComputerDevices(
    devicePoolForAgent(devices, isWorkspaceAgent),
    {
      activeDeviceId: executionTarget === 'device' ? boundDeviceId : undefined,
      localMachineIds: isDesktop ? localMachineDeviceIds : [],
      ownWorkspaceDeviceId: ownWorkspaceDevice?.deviceId,
    },
  );
  const { personal, privateWorkspace, workspace } = groupExecutionTargetDevices(otherDevices);
  const privateDevices = isWorkspaceAgent
    ? privateWorkspace.filter((d) => !isManagedCloudDevice(d))
    : [];
  // A pick for everyone cannot name a device only the caller can reach: say so
  // on the rows rather than after a failed save. Under Only me they are fine,
  // and a private Agent's owner may pick any of them.
  const editsWorkspaceDefault = pickScope === 'workspace';
  const privateDeviceBlock =
    pickScope === 'self'
      ? undefined
      : getPrivateDeviceBlock({
          isWorkspaceAgent,
          selectionPolicy: sharedSelectionPolicy,
          visibility: agentVisibility,
        });
  const privateDeviceBlockedReason = privateDeviceBlock
    ? t(
        privateDeviceBlock === 'fixed'
          ? 'setting:settingAgent.devicePolicy.privateDeviceFixed'
          : 'setting:settingAgent.devicePolicy.privateDevicePublicAgent',
      )
    : undefined;
  const sharedLocalUnavailable = editsWorkspaceDefault
    ? t('heteroAgent.executionTarget.sharedLocalUnavailable')
    : undefined;
  const workspaceDevices = isWorkspaceAgent ? workspace : [];
  const workspaceCloudDevices = isWorkspaceAgent
    ? [...privateWorkspace, ...workspace].filter(isManagedCloudDevice)
    : [];
  const workspaceOwnDevices = workspaceDevices.filter((d) => !isManagedCloudDevice(d));
  const personalOnlyDevices = isWorkspaceAgent ? [] : personal;
  const personalCloudDevices = personalOnlyDevices.filter(isManagedCloudDevice);
  const personalOwnDevices = personalOnlyDevices.filter((d) => !isManagedCloudDevice(d));
  // Workspace agents always render the Private / Workspace group split (even
  // when one side is empty — the labels tell the user which pool they're
  // looking at). Personal mode stays flat.
  const showDeviceGroups = isWorkspaceAgent;

  // Empty-state accounting must use the rows the CURRENT agent can actually
  // pick (post scope filtering) — a workspace agent whose members only have
  // personal devices would otherwise render neither devices nor an empty state.
  // The pool rule itself lives in `devicePoolForAgent`, shared with every other
  // surface that lists devices for an agent (e.g. the Task run-location chip).
  const deviceRows = devicePoolForAgent(devices, isWorkspaceAgent);
  // Only a server-confirmed list can say the pool is empty: a stored copy may
  // lack this pool's rows (stale, or past the persisted-row cap).
  const poolStatus = getDevicePoolStatus({
    error: deviceListError,
    isConfirmed: isDeviceListConfirmed,
    isValidating: isDeviceListValidating,
    rowCount: deviceRows.length,
  });
  const isPoolEmpty = poolStatus === 'empty';
  const hasCloudMachine = deviceRows.some(isManagedCloudDevice);
  const showCloudMachineCard =
    !hasCloudMachine && poolStatus !== 'loading' && poolStatus !== 'error';
  // On web with no device, the prominent download card below replaces the small
  // header link — avoid showing the same CTA twice. Workspace agents get the
  // enroll hint instead: downloading the desktop app wouldn't help until the
  // machine is enrolled into the workspace pool.
  const showWebDownloadCard = !isDesktop && !isWorkspaceAgent && isPoolEmpty;
  const showWorkspaceEnrollHint = isWorkspaceAgent && isPoolEmpty;
  const isThisComputerBound =
    isDesktop && !!boundDevice && isThisComputerDevice(boundDevice, localMachineDeviceIds);

  // Compute chip
  let chipIcon: ReactNode = <ExecutionTargetIcon target={'sandbox'} />;
  let chipLabel = t('heteroAgent.executionTarget.sandbox');
  if (chipExecutionTarget === 'none') {
    chipIcon = <ExecutionTargetIcon target={'none'} />;
    chipLabel = t('heteroAgent.executionTarget.none');
  } else if (chipExecutionTarget === 'auto') {
    chipIcon = <ExecutionTargetIcon target={'auto'} />;
    chipLabel = t('heteroAgent.executionTarget.auto');
    // A bare "Auto" hides three different runs: one online device is used
    // directly, several leave the pick to the Agent, none runs without a
    // device. Say which one, from the pool the server dispatches among.
    if (canShowExecutionTargetSelector) {
      const autoSummary = summarizeAutoTarget({
        isConfirmed: isDeviceListConfirmed,
        pool: autoDispatchPool({ boundDeviceId, devices, isWorkspaceAgent }),
      });
      if (autoSummary.kind === 'single') {
        const name =
          isDesktop && isThisComputerDevice(autoSummary.device, localMachineDeviceIds)
            ? t('heteroAgent.executionTarget.local')
            : autoSummary.device.friendlyName ||
              autoSummary.device.hostname ||
              t('heteroAgent.executionTarget.unknownDevice');
        chipLabel = t('heteroAgent.executionTarget.autoOn', { name });
      } else if (autoSummary.kind === 'multiple') {
        chipLabel = t('heteroAgent.executionTarget.autoAgentPicks');
      } else if (autoSummary.kind === 'none') {
        chipLabel = t('heteroAgent.executionTarget.autoNoDevice');
      }
    }
  } else if (chipExecutionTarget === 'local') {
    // 本机始终使用通用的本地电脑图标，不区分具体平台
    chipIcon = <ExecutionTargetIcon target={canShowExecutionTargetSelector ? 'local' : 'device'} />;
    chipLabel = t(
      canShowExecutionTargetSelector
        ? 'heteroAgent.executionTarget.local'
        : 'heteroAgent.executionTarget.workspaceGroup',
    );
    // A fenced run looks identical to an unfenced one until a command fails, so
    // the chip — the only always-visible surface — has to say which it is.
    if (canShowExecutionTargetSelector && localSandboxEnabled) {
      chipIcon = <Icon icon={ShieldCheckIcon} />;
      chipLabel = t('heteroAgent.executionTarget.localSandbox');
    }
  } else if (chipExecutionTarget === 'device') {
    chipIcon = (
      <ExecutionTargetIcon
        devicePlatform={boundDevice?.platform}
        isCloud={!!boundDevice && isManagedCloudDevice(boundDevice)}
        target={'device'}
      />
    );
    chipLabel = canShowExecutionTargetSelector
      ? (boundDevice?.friendlyName ??
        boundDevice?.hostname ??
        t('heteroAgent.executionTarget.unknownDevice'))
      : t('heteroAgent.executionTarget.workspaceGroup');
    // On desktop, this machine reads as "This computer" — elsewhere (web,
    // mobile) it really is remote, so it keeps its machine name.
    if (canShowExecutionTargetSelector && isThisComputerBound) {
      chipIcon = <ExecutionTargetIcon target={'local'} />;
      chipLabel = t('heteroAgent.executionTarget.local');
    }
  }
  // A cwd with no recorded machine: naming the agent default here would pair
  // it with a path that may live on another computer.
  const isMachineChip = chipExecutionTarget === 'local' || chipExecutionTarget === 'device';
  if (topicDeviceUnknown && canShowExecutionTargetSelector && isMachineChip) {
    chipIcon = <ExecutionTargetIcon target={'device'} />;
    chipLabel = t('heteroAgent.executionTarget.unknownDevice');
  }
  if (targetUnselected && canShowExecutionTargetSelector) {
    chipIcon = <ExecutionTargetIcon target={'none'} />;
    chipLabel = t('heteroAgent.executionTarget.unselected');
  }

  // Tag the row that runs this topic, so it reads as the conversation's own
  // machine rather than the agent default. A `fixed` target may point
  // elsewhere, in which case nothing is tagged.
  const effectiveMachineId =
    executionTarget === 'device'
      ? boundDeviceId
      : executionTarget === 'local'
        ? (currentDeviceId ?? boundDeviceId)
        : undefined;
  const topicTag =
    topicDeviceId && effectiveMachineId === topicDeviceId
      ? t('heteroAgent.executionTarget.topicTag')
      : undefined;
  const tagsFor = (active: boolean, tags: ReactNode[] = []) =>
    active && topicTag ? [...tags, topicTag] : tags;

  // The checkmark follows the scope being edited: the default under Everyone,
  // and nothing under Only me until the caller has a pick of their own.
  const showsWorkspaceDefault = editsOthersDefault;
  const awaitsOwnPick = pickScope === 'self' && !scopeView.hasOverride;
  const isActive = (target: DeviceExecutionTarget, deviceId?: string) => {
    if (awaitsOwnPick) return false;
    if (showsWorkspaceDefault)
      return (
        scopeView.workspaceDefault.target === target &&
        (target !== 'device' || scopeView.workspaceDefault.deviceId === deviceId)
      );
    if (target === 'device') return executionTarget === 'device' && boundDeviceId === deviceId;
    // The two local rows share one target and are told apart by the sandbox
    // flag, so neither may claim the checkmark on the other's behalf.
    if (target === 'local')
      return !targetUnselected && executionTarget === 'local' && !localSandboxEnabled;
    return executionTarget === target;
  };

  const isLocalSandboxActive =
    !showsWorkspaceDefault && !awaitsOwnPick && executionTarget === 'local' && localSandboxEnabled;

  const showLocalRow = isDesktop && (!ownWorkspaceDevice || isActive('local'));
  const activeDeviceId = executionTarget === 'device' ? boundDeviceId : undefined;
  const renderDeviceRow = (
    d: DeviceListItem,
    {
      blockedReason,
      showEnroller,
      thisComputer = false,
    }: { blockedReason?: string; showEnroller?: boolean; thisComputer?: boolean } = {},
  ) => {
    const rowTags = tagsFor(isActive('device', d.deviceId));
    const withBrainTag =
      brainHint.brainDeviceId && d.deviceId === brainHint.brainDeviceId && brainHint.brainTag
        ? [brainHint.brainTag, ...rowTags]
        : rowTags;
    return (
      <DeviceOptionRow
        active={isActive('device', d.deviceId)}
        blockedReason={blockedReason}
        device={d}
        key={d.deviceId}
        // Users pick a machine, not a transport: this one is "This computer".
        label={thisComputer ? t('heteroAgent.executionTarget.local') : undefined}
        reconnecting={reconnectingDeviceId === d.deviceId}
        showEnroller={showEnroller}
        tags={withBrainTag}
        onReconnect={() => void handleReconnectDevice(d)}
        onSelect={() => void handleSelect('device', d.deviceId)}
      />
    );
  };

  // Owning a cloud machine already hides the create card below, so the way to
  // another one sits at the foot of the cloud machines submenu: the new machine
  // joins the same pool and the conversation switches to it once created.
  const cloudMachineCreateFooter = (
    <ManagedDeviceCreateEntry
      defaultName={agentDefaultDeviceName}
      placement={'menuFooter'}
      scope={isWorkspaceAgent ? 'workspace' : 'personal'}
      surface={'chat_switcher'}
      visibility={createManagedVisibility}
      onBeforeOpen={() => setOpen(false)}
      onCreated={(created) => {
        void handleSelect('device', created.deviceId);
      }}
    />
  );

  const content = (
    <Flexbox style={{ maxWidth: 280, minWidth: 240 }}>
      <div {...stylex.props(styles.header)}>
        <Flexbox horizontal align={'center'} gap={4}>
          <span {...stylex.props(styles.headerTitle)}>
            {t('heteroAgent.executionTarget.title')}
          </span>
          <Tooltip title={t('heteroAgent.executionTarget.infoTooltip')}>
            <span {...stylex.props(styles.headerInfo)}>
              <Icon icon={InfoIcon} size={ICON_SIZE.xs} />
            </span>
          </Tooltip>
        </Flexbox>
        {isDesktop || showWebDownloadCard ? (
          <button
            {...stylex.props(styles.manageButton)}
            type="button"
            onClick={() => {
              setOpen(false);
              navigate('/settings/devices');
            }}
          >
            <Icon icon={SettingsIcon} />
            <span>{t('heteroAgent.executionTarget.manage')}</span>
          </button>
        ) : (
          <a
            {...stylex.props(styles.headerLink)}
            href={DOWNLOAD_URL.default}
            rel="noreferrer"
            target="_blank"
          >
            <Icon icon={ExternalLinkIcon} />
            <span>{t('heteroAgent.executionTarget.downloadDesktop')}</span>
          </a>
        )}
      </div>
      {scopeView.scoped && scopeView.scope ? (
        <ExecutionScopeSwitch
          view={scopeView}
          onUseDefault={() => void clearExecutionTargetOverride()}
        />
      ) : null}
      {/* This computer, alone at the top: on desktop the default is to run
          right here, so it is not one more machine in a remote list. `local`
          pins this desktop's personal `deviceId`, so on a published Workspace
          Agent it is only an Only-me choice, never the workspace default.
          Once this machine has its own
          workspace row, that row stands in for it (through the gateway) and the
          plain row stays only while it is still the active pick. */}
      {showLocalRow ? (
        <OptionRow
          compact
          active={isActive('local')}
          desc={sharedLocalUnavailable}
          disabled={!!sharedLocalUnavailable}
          icon={<ExecutionTargetIcon target={'local'} />}
          label={t('heteroAgent.executionTarget.local')}
          tags={tagsFor(isActive('local'))}
          onClick={() => void handleSelect('local', undefined, false)}
        />
      ) : null}
      {/* Next to the plain row (a bound personal row, or a workspace row while
          `local` is still the pick) it keeps its machine name, so two rows
          never both read "This computer". */}
      {thisComputerDevices.map((d) =>
        renderDeviceRow(d, {
          blockedReason:
            d.scope === 'workspace' && d.visibility === 'private'
              ? privateDeviceBlockedReason
              : undefined,
          thisComputer: !showLocalRow,
        }),
      )}
      {/* The first level is one plain list with no section labels: auto, the
          sandboxes, then a row per device group whose choices open beside it.
          A heterogeneous agent has no auto row. "No device" is never a choice:
          an agent in agent mode always has somewhere to run. */}
      {isHetero ? null : (
        <OptionRow
          compact
          active={isActive('auto')}
          icon={<ExecutionTargetIcon target={'auto'} />}
          label={t('heteroAgent.executionTarget.auto')}
          onClick={() => void handleSelect('auto')}
        />
      )}
      {/* One cloud sandbox, picked directly: it always runs as a temporary
          sandbox now that the drive is gone, and the pick drops any drive
          placement the conversation still carries. A runtime that cannot use
          it gets a disabled row saying why. */}
      {supportsSandbox ? (
        <OptionRow
          compact
          active={isActive('sandbox')}
          icon={<ExecutionTargetIcon target={'sandbox'} />}
          label={t('heteroAgent.executionTarget.sandbox')}
          testId={'cloud-sandbox-row'}
          badge={
            <Tag color={'green'} size={'small'} style={{ flex: 'none' }}>
              {t('heteroAgent.executionTarget.sandboxFreeTag')}
            </Tag>
          }
          onClick={() => void handleSelectSandbox()}
        />
      ) : (
        <OptionRow
          compact
          disabled
          icon={<ExecutionTargetIcon target={'sandbox'} />}
          label={t('heteroAgent.executionTarget.sandbox')}
          desc={t('heteroAgent.executionTarget.sandboxUnsupported', {
            name: heteroType ? HETEROGENEOUS_TYPE_LABELS[heteroType] : undefined,
          })}
          onClick={() => {}}
        />
      )}
      {/* This machine, fenced: writes confined to the working
          directory, network denied unless the switch opens the registry
          allowlist. Shown even when the host can't provide a sandbox — disabled,
          carrying the real reason, because "unavailable" here usually means
          "not installed yet" and silently hiding the feature would strand the
          user with no way to find out why. Hidden as a whole while the entry is
          switched off; see `LOCAL_SANDBOX_ENTRY_ENABLED`. */}
      {showLocalSandboxRow ? (
        <OptionRow
          compact
          active={isLocalSandboxActive}
          disabled={!canUseLocalSandbox || !!sharedLocalUnavailable}
          icon={<Icon icon={ShieldCheckIcon} size={ICON_SIZE.xs} />}
          label={t('heteroAgent.executionTarget.localSandbox')}
          tags={tagsFor(isLocalSandboxActive)}
          desc={
            sharedLocalUnavailable ??
            (canUseLocalSandbox
              ? t(
                  localSandboxNetwork
                    ? 'heteroAgent.executionTarget.localSandboxDescNetwork'
                    : 'heteroAgent.executionTarget.localSandboxDesc',
                )
              : // Prefer the actionable instruction (Linux's "install this
                // package") over the backend's raw diagnostic when we have one.
                (sandboxCapability?.instructions ??
                t('heteroAgent.executionTarget.localSandboxUnavailable', {
                  reason: sandboxCapability?.reason ?? '',
                })))
          }
          extra={
            sharedLocalUnavailable ? undefined : canUseLocalSandbox ? (
              <>
                <InstantSwitch
                  enabled={localSandboxNetwork}
                  size={'small'}
                  onChange={handleToggleSandboxNetwork}
                />
                <Tooltip title={t('heteroAgent.executionTarget.localSandboxNetworkTip')}>
                  <span {...stylex.props(styles.extraInfo)}>
                    <Icon icon={InfoIcon} size={ICON_SIZE.xs} />
                  </span>
                </Tooltip>
              </>
            ) : sandboxCapability?.canInstall ? (
              // The backend is missing but we can provision it — a dead-end row
              // would leave the user to discover a CLI incantation on their own.
              <Button loading={isInstallingSandbox} size={'small'} onClick={handleInstallSandbox}>
                {t('heteroAgent.executionTarget.localSandboxSetUp')}
              </Button>
            ) : undefined
          }
          onClick={() => void handleSelect('local', undefined, true)}
        />
      ) : null}
      {/* Devices sit one level down too, a row per group: the list keeps
          growing, and the environments above should not scroll away with it. */}
      {showDeviceGroups && workspaceCloudDevices.length > 0 ? (
        <DeviceGroupSubmenu
          activeDeviceId={activeDeviceId}
          devices={workspaceCloudDevices}
          footer={cloudMachineCreateFooter}
          kind={'cloud'}
          label={t('heteroAgent.executionTarget.cloudMachinesGroup')}
          renderDevice={(d) =>
            renderDeviceRow(d, {
              blockedReason: d.visibility === 'private' ? privateDeviceBlockedReason : undefined,
              // A shared cloud machine is someone's, like a shared device.
              showEnroller: d.visibility !== 'private',
            })
          }
        />
      ) : null}
      {showDeviceGroups && privateDevices.length > 0 ? (
        <DeviceGroupSubmenu
          activeDeviceId={activeDeviceId}
          devices={privateDevices}
          kind={'private'}
          label={t('heteroAgent.executionTarget.personalGroup')}
          renderDevice={(d) => renderDeviceRow(d, { blockedReason: privateDeviceBlockedReason })}
        />
      ) : null}
      {showDeviceGroups && workspaceOwnDevices.length > 0 ? (
        <DeviceGroupSubmenu
          activeDeviceId={activeDeviceId}
          devices={workspaceOwnDevices}
          kind={'workspace'}
          label={t('heteroAgent.executionTarget.workspaceGroup')}
          // Members share this pool, so each machine says whose it is.
          renderDevice={(d) => renderDeviceRow(d, { showEnroller: true })}
        />
      ) : null}
      {!showDeviceGroups && personalCloudDevices.length > 0 ? (
        <DeviceGroupSubmenu
          activeDeviceId={activeDeviceId}
          devices={personalCloudDevices}
          footer={cloudMachineCreateFooter}
          kind={'cloud'}
          label={t('heteroAgent.executionTarget.cloudMachinesGroup')}
          renderDevice={renderDeviceRow}
        />
      ) : null}
      {!showDeviceGroups && personalOwnDevices.length > 0 ? (
        <DeviceGroupSubmenu
          activeDeviceId={activeDeviceId}
          devices={personalOwnDevices}
          kind={'devices'}
          renderDevice={renderDeviceRow}
          label={t(
            isDesktop
              ? 'heteroAgent.executionTarget.otherDevicesGroup'
              : 'heteroAgent.executionTarget.myDevicesGroup',
          )}
        />
      ) : null}
      {poolStatus === 'loading' ? (
        <div {...stylex.props(styles.empty)}>{t('heteroAgent.executionTarget.loading')}</div>
      ) : null}
      {poolStatus === 'error' ? (
        <div {...stylex.props(styles.empty)}>
          {t('heteroAgent.executionTarget.loadFailed')}{' '}
          <a
            role="button"
            onClick={() => {
              void refreshDevices();
            }}
          >
            {t('retry', { ns: 'common' })}
          </a>
        </div>
      ) : null}
      {/* Workspace agent with no workspace device: personal machines are
          suppressed above, so guide the user to enroll one into the shared
          pool instead of showing a bare menu. */}
      {showWorkspaceEnrollHint ? (
        <div {...stylex.props(styles.empty)}>
          {t('heteroAgent.executionTarget.noWorkspaceDevices', {
            cmd: `lh connect --workspace ${agentWorkspaceId}`,
          })}
        </div>
      ) : null}
      {/* Highlight Cloud Machine whenever the user has none yet — positioned
          above desktop download on web so cloud conversion leads the flow. */}
      {showCloudMachineCard ? (
        <ManagedDeviceCreateEntry
          defaultName={agentDefaultDeviceName}
          placement={'menu'}
          scope={isWorkspaceAgent ? 'workspace' : 'personal'}
          surface={'chat_switcher'}
          visibility={createManagedVisibility}
          onBeforeOpen={() => setOpen(false)}
          onCreated={(created) => {
            void handleSelect('device', created.deviceId);
          }}
        />
      ) : null}
      {/* On web with no remote device, guide the user to the desktop app (which
          unlocks local execution + `lh connect`) rather than a muted dead-end. */}
      {showWebDownloadCard ? (
        <a
          {...stylex.props(styles.downloadCard)}
          href={DOWNLOAD_URL.default}
          rel="noreferrer"
          target="_blank"
        >
          <div {...stylex.props(styles.optionIcon)}>
            <Icon icon={MonitorDownIcon} size={ICON_SIZE.xs} />
          </div>
          <div {...stylex.props(styles.optionMeta)}>
            <div {...stylex.props(styles.optionTitle)}>
              {t('heteroAgent.executionTarget.downloadDesktopTitle')}
            </div>
            <div {...stylex.props(styles.desc)}>
              {t('heteroAgent.executionTarget.downloadDesktopDesc')}
            </div>
          </div>
          <Icon
            className={stylex.props(styles.downloadCardArrow).className}
            icon={ExternalLinkIcon}
            size={ICON_SIZE.xs}
          />
        </a>
      ) : null}
      {brainHint.footer}
    </Flexbox>
  );

  const chip = (
    <div {...stylex.props(styles.button, !canShowExecutionTargetSelector && styles.buttonReadonly)}>
      {chipIcon}
      <span {...stylex.props(styles.buttonLabel)}>{chipLabel}</span>
      {canShowExecutionTargetSelector && scopeView.runSource === 'self' ? (
        <Tag size={'small'}>{t('heteroAgent.executionTarget.scope.self')}</Tag>
      ) : null}
      {load && <DeviceLoadMeter load={load} />}
      {canShowExecutionTargetSelector ? <Icon icon={ChevronDownIcon} /> : null}
    </div>
  );

  // Locked: reaching here with the chip visible means the author fixed the
  // execution target in the Agent Profile (a member without use access never
  // renders the chip at all), so name the environment and say why it's pinned
  // instead of leaving an inert label.
  if (!canShowExecutionTargetSelector)
    return (
      <Tooltip
        title={formatLockedControlTooltip(chipLabel, t('heteroAgent.executionTarget.fixedTip'))}
      >
        {chip}
      </Tooltip>
    );

  return (
    <Popover
      content={content}
      open={open}
      placement={placement ?? 'topLeft'}
      styles={{ content: { padding: 4 } }}
      trigger="click"
      onOpenChange={setOpen}
    >
      {/* A stable wrapper, so adding the load tooltip never swaps the popover's anchor. */}
      <div>{open || !load ? chip : <Tooltip title={load.summary}>{chip}</Tooltip>}</div>
    </Popover>
  );
});

HeteroDeviceSwitcher.displayName = 'HeteroDeviceSwitcher';

export default HeteroDeviceSwitcher;
