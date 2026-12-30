'use client';

import { isDesktop } from '@lobechat/const';
import type {
  ExternalAgentType,
  HeterogeneousAgentScanStatus,
  HeterogeneousAgentType,
} from '@lobechat/heterogeneous-agents';
import { isExternalAgentType } from '@lobechat/heterogeneous-agents';
import type { DeviceListItem } from '@lobechat/types';
import { agentDisplayName } from '@lobechat/types';
import {
  Alert,
  Button,
  Checkbox,
  createModal,
  Flexbox,
  Icon,
  Input,
  type ModalInstance,
  ScrollArea,
  Text,
  TextArea,
  Tooltip,
  useModalContext,
} from '@lobehub/ui';
import { Surface } from '@lobehub/ui/dashboard';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { t as i18nT } from 'i18next';
import {
  ArrowLeft,
  CheckCircle2,
  Download,
  LaptopIcon,
  RefreshCw,
  TerminalIcon,
} from 'lucide-react';
import { memo, type ReactNode, useCallback, useEffect, useMemo, useReducer, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useActiveWorkspaceId } from '@/business/client/hooks/useActiveWorkspaceId';
import AsyncError from '@/components/AsyncError';
import CommandLine from '@/components/CommandLine';
import { ICON_SIZE } from '@/const/iconSize';
import { DOWNLOAD_URL } from '@/const/url';
import CreateVisibilityField, {
  type CreateVisibility,
  useCreateVisibility,
} from '@/features/CreateVisibilityField';
import {
  isCurrentMachineDevice,
  splitPickerDevices,
  useCurrentMachine,
} from '@/features/DeviceManager/devicePicker';
import { getDeviceIcon } from '@/features/DeviceManager/getDeviceIcon';
import { OfflineDevicesToggle } from '@/features/DeviceManager/OfflineDevicesToggle';
import type { SyncHistoryResult } from '@/features/HeteroSessionImport/syncAgentHistory';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { deviceService } from '@/services/device';
import { useAgentStore } from '@/store/agent';
import { heteroAgentDefaultName } from '@/store/agent/utils/heteroAgentDefaultName';
import { useChatStore } from '@/store/chat';
import { isDevicePresenceUnknown, useDeviceList } from '@/store/device';
import { useHomeStore } from '@/store/home';
import { densityTokens } from '@/styles/density.stylex';
import { sx } from '@/styles/sx';

import { getDeviceListState, getScanDeviceOption, isListableDevice } from './deviceListState';
import { DeviceSwitch } from './DeviceSwitch';
import { persistWorkspaceDeviceOverrides, resolveConnectPlan } from './localTarget';
import type { ConnectableProvider, ConnectAgentProfile } from './providers';
import { buildConnectAgentConfig, CONNECTABLE_PROVIDERS } from './providers';
import {
  supportsHistorySync,
  syncCreatedAgentsHistory,
  SyncHistoryCheckbox,
  SyncHistoryResultText,
} from './SyncHistory';
import type { ScanTarget } from './useAgentScan';
import { useAgentScan } from './useAgentScan';

const pulse = stylex.keyframes({
  '50%': { opacity: 0.45 },
});

const styles = stylex.create({
  agentListScrollbar: {
    width: '2px',
    marginBlock: '12px',
    marginInlineEnd: '4px',
  },
  agentListThumb: {
    backgroundColor: cssVar.colorFill,
    backgroundImage: 'none',
  },
  agentListViewport: {
    overscrollBehavior: 'contain',
    maxHeight: 'min(50dvh, 400px)',
  },
  commandHint: {
    display: 'flex',
    gap: densityTokens['--lobe-density-content-gap'],
    alignItems: 'center',
    justifyContent: 'space-between',
    minWidth: 0,
    paddingInline: '4px',
  },
  commandHintText: {
    overflow: 'hidden',
    minWidth: 0,
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  dot: {
    flex: 'none',
    width: '8px',
    height: '8px',
    borderRadius: '50%',
    backgroundColor: cssVar.colorSuccess,
    backgroundImage: 'none',
  },
  dotOff: {
    flex: 'none',
    width: '8px',
    height: '8px',
    borderRadius: '50%',
    backgroundColor: cssVar.colorTextQuaternary,
    backgroundImage: 'none',
  },
  emptyHero: {
    paddingBlock: '24px',
    paddingInline: '24px',
    textAlign: 'center',
    backgroundColor: cssVar.colorFillQuaternary,
    backgroundImage: 'none',
  },
  emptyOption: {
    display: 'flex',
    flexDirection: 'column',
    gap: '10px',
    alignItems: 'flex-start',
    minWidth: 0,
    minHeight: '152px',
    padding: '18px',
    backgroundColor: cssVar.colorBgContainer,
    backgroundImage: 'none',
  },
  emptyOptionAction: {
    display: 'flex',
    alignItems: 'center',
    width: '100%',
    minHeight: '28px',
    marginBlockStart: 'auto',
  },
  // What an empty option's action holds fills the action's width.
  emptyOptionActionChild: {
    width: '100%',
  },
  emptyOptions: {
    display: 'grid',
    gridTemplateColumns: '1fr 1fr',
    gap: '1px',
    borderBlockStartWidth: '1px',
    borderBlockStartStyle: 'solid',
    borderBlockStartColor: cssVar.colorBorderSecondary,
    backgroundColor: cssVar.colorBorderSecondary,
    backgroundImage: 'none',
  },
  emptyOptionIcon: {
    display: 'flex',
    flex: 'none',
    alignItems: 'center',
    justifyContent: 'center',
    width: '40px',
    height: '40px',
    borderRadius: cssVar.borderRadius,
    color: cssVar.colorTextSecondary,
    backgroundColor: cssVar.colorFillTertiary,
    backgroundImage: 'none',
  },
  heroIcon: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: '52px',
    height: '52px',
    borderRadius: cssVar.borderRadiusLG,
    color: cssVar.colorText,
    backgroundColor: cssVar.colorFillSecondary,
    backgroundImage: 'none',
  },
  iconBox: {
    display: 'flex',
    flex: 'none',
    alignItems: 'center',
    justifyContent: 'center',
    width: '36px',
    height: '36px',
    borderRadius: cssVar.borderRadius,
    backgroundColor: cssVar.colorFillTertiary,
    backgroundImage: 'none',
  },
  mono: {
    fontFamily: cssVar.fontFamilyCode,
    fontSize: '12px',
    color: cssVar.colorTextTertiary,
  },
  row: {
    cursor: 'pointer',
    display: 'flex',
    gap: densityTokens['--lobe-density-content-gap'],
    alignItems: 'center',
    paddingBlock: densityTokens['--lobe-density-content-gap'],
    paddingInline: densityTokens['--lobe-density-card-padding'],
    transitionProperty: 'background',
    transitionDuration: '0.15s',
    borderBlockEndWidth: { 'default': null, ':not(:last-child)': '1px' },
    borderBlockEndStyle: { 'default': null, ':not(:last-child)': 'solid' },
    borderBlockEndColor: { 'default': null, ':not(:last-child)': cssVar.colorBorderSecondary },
    backgroundColor: { 'default': null, ':hover': cssVar.colorFillTertiary },
  },
  rowDisabled: {
    cursor: 'not-allowed',
    opacity: 0.5,
    backgroundColor: { 'default': null, ':hover': 'transparent' },
  },
  rowStatic: {
    cursor: 'default',
    backgroundColor: { 'default': null, ':hover': 'transparent' },
  },
  skeletonBar: {
    height: '10px',
    borderRadius: '5px',
    backgroundColor: cssVar.colorFillSecondary,
    backgroundImage: 'none',
    animationName: pulse,
    animationDuration: '1.4s',
    animationTimingFunction: 'ease-in-out',
    animationIterationCount: 'infinite',
  },
  skeletonCircle: {
    flex: 'none',
    width: '32px',
    height: '32px',
    borderRadius: '50%',
    backgroundColor: cssVar.colorFillSecondary,
    backgroundImage: 'none',
    animationName: pulse,
    animationDuration: '1.4s',
    animationTimingFunction: 'ease-in-out',
    animationIterationCount: 'infinite',
  },
  skeletonSquare: {
    width: '36px',
    height: '36px',
    borderRadius: cssVar.borderRadius,
  },
});

interface CreatedAgent {
  agentId: string;
  locationLabel: string;
  provider: ConnectableProvider;
  /** Outcome of the "sync history" step; absent when it was not run. */
  sync?: SyncHistoryResult;
  title: string;
  version?: string;
}

const SectionLabel = memo<{ children: ReactNode }>(({ children }) => (
  <Text fontSize={12} style={{ paddingInline: 4 }} type={'secondary'}>
    {children}
  </Text>
));

const SKELETON_WIDTHS = [90, 70, 110, 80, 100, 75, 95];

const SkeletonRow = memo<{ squareIcon?: boolean; width: number }>(({ squareIcon, width }) => (
  <div {...stylex.props(styles.row, styles.rowStatic)}>
    <div {...stylex.props(styles.skeletonCircle, squareIcon && styles.skeletonSquare)} />
    {/* Column height matches a real row's two-line text block so the
        scanning → done swap doesn't shift the modal */}
    <Flexbox flex={1} gap={10} justify={'center'} style={{ height: 42 }}>
      <div {...sx(styles.skeletonBar, { width })} />
      <div {...sx(styles.skeletonBar, { opacity: 0.6, width: width * 1.6 })} />
    </Flexbox>
  </div>
));

const ScrollableAgentList = memo<{ children: ReactNode }>(({ children }) => (
  <Surface padded={false}>
    <ScrollArea
      disableContentFit
      scrollFade
      scrollbarProps={{ className: stylex.props(styles.agentListScrollbar).className }}
      thumbProps={{ className: stylex.props(styles.agentListThumb).className }}
      viewportProps={{ className: stylex.props(styles.agentListViewport).className }}
    >
      {children}
    </ScrollArea>
  </Surface>
));

ScrollableAgentList.displayName = 'ScrollableAgentList';

const DeviceRow = memo<{
  icon: ReactNode;
  offline?: boolean;
  onClick?: () => void;
  statusText: string;
  subtitle: string;
  title: string;
}>(({ icon, offline, onClick, statusText, subtitle, title }) => (
  <div
    {...stylex.props(styles.row, offline && styles.rowDisabled)}
    role={'button'}
    tabIndex={offline ? -1 : 0}
    onClick={offline ? undefined : onClick}
  >
    <div {...stylex.props(styles.iconBox)}>{icon}</div>
    <Flexbox flex={1} gap={2} style={{ minWidth: 0 }}>
      <Text ellipsis strong>
        {title}
      </Text>
      <Text fontSize={12} type={'secondary'}>
        {subtitle}
      </Text>
    </Flexbox>
    <Flexbox horizontal align={'center'} gap={6} style={{ flex: 'none' }}>
      <div {...stylex.props(offline ? styles.dotOff : styles.dot)} />
      <Text fontSize={12} type={'secondary'}>
        {statusText}
      </Text>
    </Flexbox>
  </div>
));

const AgentScanRow = memo<{
  onToggle: () => void;
  provider: ConnectableProvider;
  selected: boolean;
  status?: HeterogeneousAgentScanStatus;
  subtitle: string;
  unavailableText: string;
}>(({ onToggle, provider, selected, status, subtitle, unavailableText }) => {
  const available = status?.available === true;
  const row = (
    <div
      {...stylex.props(styles.row, !available && styles.rowDisabled)}
      aria-disabled={!available}
      role={'button'}
      tabIndex={available ? 0 : -1}
      onClick={available ? onToggle : undefined}
    >
      <provider.brand.Avatar size={32} />
      <Flexbox flex={1} gap={1} style={{ minWidth: 0 }}>
        <Text strong>{provider.title}</Text>
        <Text ellipsis fontSize={12} type={'secondary'}>
          {subtitle}
        </Text>
      </Flexbox>
      {available ? (
        <>
          {status?.version && <span {...stylex.props(styles.mono)}>{status.version}</span>}
          <Checkbox checked={selected} style={{ pointerEvents: 'none' }} />
        </>
      ) : (
        <Text fontSize={12} type={'secondary'}>
          {unavailableText}
        </Text>
      )}
    </div>
  );

  if (!available && status?.reason) return <Tooltip title={status.reason}>{row}</Tooltip>;
  return row;
});

export interface OpenConnectAgentModalOptions {
  groupId?: string;
  initialDevice?: DeviceListItem;
  showOpenChat?: boolean;
  visibility?: 'private' | 'public';
}

interface ConnectAgentContentProps extends OpenConnectAgentModalOptions {
  /** A single agent being created. Device onboarding can still connect several at once. */
  draft?: {
    avatar?: string;
    name?: string;
    onBack: () => void;
    onCreated: (id: string, device: ScanTarget['kind']) => void;
    onCreatingChange?: (creating: boolean) => void;
    title: string;
  };
  onTitleChange?: (title: string) => void;
}

export const ConnectAgentContent = memo<ConnectAgentContentProps>(
  ({
    draft,
    groupId,
    initialDevice,
    onTitleChange,
    showOpenChat = true,
    visibility: initialVisibility,
  }) => {
    const { t } = useTranslation(['chat', 'device']);
    // Same "Private / Workspace" field as the create-agent form; the caller's
    // value is only where it starts.
    const visibilityState = useCreateVisibility({ groupId, visibility: initialVisibility });
    const visibility = visibilityState.value;
    const { close, setCanDismissByClickOutside } = useModalContext();
    const navigate = useWorkspaceAwareNavigate();
    const storeCreateAgent = useAgentStore((s) => s.createAgent);
    const currentMachine = useCurrentMachine();
    const currentDeviceId = currentMachine.ids[0];
    const [showOffline, setShowOffline] = useState(false);
    const refreshAgentList = useHomeStore((s) => s.refreshAgentList);
    const refreshTopic = useChatStore((s) => s.refreshTopic);

    // Workspace agents must bind workspace devices: a workspace agent on a
    // personal device is unreachable to other members and rejected server-side.
    const activeWorkspaceId = useActiveWorkspaceId();
    const restrictToWorkspaceDevices = Boolean(activeWorkspaceId);
    const ownMachinesOnly = !!draft;

    // A preselected device the picker would not list starts at the picker instead.
    const preselected =
      initialDevice && isListableDevice(initialDevice, restrictToWorkspaceDevices, ownMachinesOnly)
        ? initialDevice
        : undefined;
    // On desktop the wizard opens straight on an agent list (this computer's,
    // unless a device was preselected); other devices are a switch above it.
    const deviceInline = isDesktop;
    const [step, setStep] = useState(preselected || deviceInline ? 1 : 0);
    const [target, setTarget] = useState<ScanTarget | null>(() =>
      preselected
        ? { device: preselected, kind: 'device' }
        : deviceInline
          ? { kind: 'local' }
          : null,
    );
    const [selectedTypes, setSelectedTypes] = useState<HeterogeneousAgentType[]>([]);
    const [profiles, setProfiles] = useState<
      Partial<Record<ExternalAgentType, ConnectAgentProfile>>
    >({});
    const [name, setName] = useState('');
    const [description, setDescription] = useState('');
    const [syncHistory, setSyncHistory] = useState(true);
    const [, bumpSyncResults] = useReducer((n: number) => n + 1, 0);
    const [creating, setCreating] = useState(false);
    const [createError, setCreateError] = useState<string | undefined>();
    const [done, setDone] = useState<CreatedAgent[] | null>(null);

    const { rescan: rescanTarget, state: scanState } = useAgentScan(target);

    useEffect(() => {
      setCanDismissByClickOutside(!creating);
    }, [creating, setCanDismissByClickOutside]);

    const {
      data: devices,
      error: deviceListError,
      isConfirmed: isDeviceListConfirmed,
      isLoading: loadingDevices,
      isValidating: fetchingDevices,
      mutate: refetchDevices,
    } = useDeviceList();

    const listableDevices = useMemo(
      () =>
        (devices ?? []).filter((d) =>
          isListableDevice(d, restrictToWorkspaceDevices, ownMachinesOnly),
        ),
      [devices, ownMachinesOnly, restrictToWorkspaceDevices],
    );
    // This computer is offered as the local option already, so its own row is
    // left out — it lends that option its name instead.
    const { available, offline } = useMemo(
      () =>
        splitPickerDevices(
          listableDevices.filter((d) => !(isDesktop && isCurrentMachineDevice(d, currentMachine))),
          currentMachine,
        ),
      [currentMachine, listableDevices],
    );
    const localRow = useMemo(
      () =>
        isDesktop
          ? listableDevices.find((d) => isCurrentMachineDevice(d, currentMachine))
          : undefined,
      [currentMachine, listableDevices],
    );
    const listedDevices = useMemo(() => [...available, ...offline], [available, offline]);
    // Rows painted from the persisted list until the server confirms presence:
    // none of them is offline yet, so "no devices" would be a guess.
    const presencePending = !isDeviceListConfirmed || listedDevices.some(isDevicePresenceUnknown);

    const deviceLabel = useCallback(
      (device: DeviceListItem) => device.friendlyName || device.hostname || device.deviceId,
      [],
    );

    // This computer goes by its own name once its row is known, so it never reads
    // as a second machine next to that row.
    const localLabel = localRow ? deviceLabel(localRow) : t('connectAgent.create.localDevice');

    const targetLabel = target?.kind === 'device' ? deviceLabel(target.device) : localLabel;

    // Also filled while scanning: a local scan reports each agent as it settles.
    const inventory = useMemo(() => {
      if (scanState.status !== 'success' && !scanState.agents) return [];
      const rank = (available?: boolean) => (available ? 0 : 1);
      return [...CONNECTABLE_PROVIDERS]
        .map((provider) => ({ provider, status: scanState.agents?.[provider.type] }))
        .sort((a, b) => rank(a.status?.available) - rank(b.status?.available));
    }, [scanState]);

    const detectedCount = inventory.filter((entry) => entry.status?.available).length;

    const selectedProviders = useMemo(
      () => CONNECTABLE_PROVIDERS.filter((provider) => selectedTypes.includes(provider.type)),
      [selectedTypes],
    );
    // Transcripts are local files: only Desktop, only this computer, and only the
    // two CLIs whose sessions the importer understands.
    const canSyncHistory =
      isDesktop &&
      target?.kind === 'local' &&
      selectedProviders.some((p) => supportsHistorySync(p.type));
    // Customize (step 3) only applies to a single selection
    const single = selectedProviders.length === 1 ? selectedProviders[0] : null;
    const singleVersion = single ? scanState.agents?.[single.type]?.version : undefined;

    const pickTarget = useCallback((next: ScanTarget) => {
      setTarget(next);
      setSelectedTypes([]);
      setProfiles({});
      setStep(1);
    }, []);

    const rescan = useCallback(() => {
      setSelectedTypes([]);
      rescanTarget();
    }, [rescanTarget]);

    const toggleType = useCallback(
      (provider: ConnectableProvider) => {
        setSelectedTypes((prev) =>
          prev.includes(provider.type)
            ? prev.filter((type) => type !== provider.type)
            : draft
              ? [provider.type]
              : [...prev, provider.type],
        );
        // Prefetch the platform's profile so create/customize can prefill
        // title / description / avatar without an extra wait.
        if (
          provider.kind === 'external' &&
          isExternalAgentType(provider.type) &&
          !profiles[provider.type]
        ) {
          const deviceId = target?.kind === 'device' ? target.device.deviceId : currentDeviceId;
          if (!deviceId) return;
          const platform = provider.type;
          void deviceService
            .getAgentProfile({ deviceId, platform })
            .then((profile) => setProfiles((prev) => ({ ...prev, [platform]: profile })))
            .catch(() => {});
        }
      },
      [currentDeviceId, draft, profiles, target],
    );

    const defaultSingleName = useCallback(
      (nextVisibility?: CreateVisibility) => {
        if (!single) return '';
        const profile = isExternalAgentType(single.type) ? profiles[single.type] : undefined;
        const productTitle = profile?.title ?? single.title;
        return (
          heteroAgentDefaultName({
            productTitle,
            visibility: nextVisibility,
            workspaceId: activeWorkspaceId,
          }) ?? productTitle
        );
      },
      [activeWorkspaceId, profiles, single],
    );

    const goConfirm = useCallback(() => {
      if (!single) return;
      const profile = isExternalAgentType(single.type) ? profiles[single.type] : undefined;
      setName(defaultSingleName(visibility));
      setDescription(profile?.description ?? '');
      setStep(2);
    }, [defaultSingleName, profiles, single, visibility]);

    // The default name says whose agent a workspace agent is ("Ann's Codex"),
    // so switching visibility on the confirm step re-derives a name the user
    // has not edited.
    const confirmVisibilityState = useMemo(
      () => ({
        ...visibilityState,
        setValue: (next: CreateVisibility) => {
          setName((current) =>
            current === defaultSingleName(visibilityState.value)
              ? defaultSingleName(next)
              : current,
          );
          visibilityState.setValue(next);
        },
      }),
      [defaultSingleName, visibilityState],
    );

    const handleCreate = useCallback(
      async (overrides?: { description?: string; name?: string }) => {
        if (!target || selectedProviders.length === 0) return;
        setCreating(true);
        draft?.onCreatingChange?.(true);
        setCreateError(undefined);
        try {
          const { createTarget, workspaceOverrideDeviceId } = await resolveConnectPlan({
            activeWorkspaceId,
            currentDeviceId,
            localRow,
            target,
          });

          const created = await Promise.all(
            selectedProviders.map(async (provider) => {
              const config = buildConnectAgentConfig({
                overrides: draft ?? overrides,
                profile: isExternalAgentType(provider.type) ? profiles[provider.type] : undefined,
                provider,
                target: createTarget,
              });
              const result = await storeCreateAgent({ config, groupId, visibility });
              return {
                agentId: result.agentId,
                locationLabel: targetLabel,
                provider,
                // Mirror the default-name seeding in createAgent so the done
                // screen shows the same label the sidebar will.
                title:
                  config.name?.trim() ||
                  heteroAgentDefaultName({
                    productTitle: config.title,
                    visibility,
                    workspaceId: activeWorkspaceId,
                  }) ||
                  agentDisplayName(config, provider.title),
                version: scanState.agents?.[provider.type]?.version,
              } satisfies CreatedAgent;
            }),
          );
          await refreshAgentList();
          if (workspaceOverrideDeviceId) {
            await persistWorkspaceDeviceOverrides(created, workspaceOverrideDeviceId);
          }
          // Background import of earlier local sessions: a long backlog never blocks the new agent.
          if (canSyncHistory && syncHistory) {
            void syncCreatedAgentsHistory(created, refreshTopic).then(bumpSyncResults);
          }
          if (draft) return draft.onCreated(created[0].agentId, target.kind);
          setDone(created);
          onTitleChange?.(
            created.length === 1
              ? t('connectAgent.create.doneTitle', { name: created[0].title })
              : t('connectAgent.create.doneTitleMany', { total: created.length }),
          );
        } catch (error) {
          setCreateError(error instanceof Error ? error.message : String(error));
        } finally {
          setCreating(false);
          draft?.onCreatingChange?.(false);
        }
      },
      [
        activeWorkspaceId,
        currentDeviceId,
        draft,
        groupId,
        localRow,
        onTitleChange,
        profiles,
        refreshAgentList,
        scanState,
        selectedProviders,
        canSyncHistory,
        refreshTopic,
        storeCreateAgent,
        syncHistory,
        bumpSyncResults,
        t,
        target,
        targetLabel,
        visibility,
      ],
    );

    const openChat = useCallback(
      (agentId: string) => {
        close();
        navigate(`/agent/${agentId}`);
      },
      [close, navigate],
    );

    // ── Done: connected summary stays inside the modal ──
    if (done) {
      return (
        <Flexbox gap={8} paddingBlock={'16px 8px'}>
          {showOpenChat && <SectionLabel>{t('connectAgent.create.doneHint')}</SectionLabel>}
          <Surface padded={false}>
            {done.map((agent) => (
              <div {...stylex.props(styles.row, styles.rowStatic)} key={agent.agentId}>
                <agent.provider.brand.Avatar size={32} />
                <Flexbox flex={1} gap={1} style={{ minWidth: 0 }}>
                  <Text strong fontSize={13}>
                    {agentDisplayName(agent)}
                  </Text>
                  <Text ellipsis fontSize={12} type={'secondary'}>
                    {agent.provider.title}
                    {agent.version ? ` ${agent.version}` : ''} · {agent.locationLabel}
                  </Text>
                  {agent.sync && <SyncHistoryResultText result={agent.sync} />}
                </Flexbox>
                <div {...stylex.props(styles.dot)} />
                {showOpenChat && (
                  <Button size={'small'} onClick={() => openChat(agent.agentId)}>
                    {t('connectAgent.create.openChat')}
                  </Button>
                )}
              </div>
            ))}
          </Surface>
          <Flexbox horizontal justify={'flex-end'} style={{ paddingBlockStart: 8 }}>
            <Button variant={'primary'} onClick={close}>
              {t('connectAgent.create.done')}
            </Button>
          </Flexbox>
        </Flexbox>
      );
    }

    // ── Step 1: choose the machine ──
    if (step === 0) {
      const isRefreshing = loadingDevices || fetchingDevices;
      const deviceListState = getDeviceListState({
        error: deviceListError,
        hasDevices: listedDevices.length > 0,
        isConfirmed: isDeviceListConfirmed,
        isFetching: isRefreshing,
      });
      const showEmpty = !isDesktop && !isRefreshing && !presencePending && available.length === 0;

      return (
        <Flexbox gap={16} paddingBlock={'16px 8px'}>
          <SectionLabel>
            {t(draft ? 'connectAgent.create.pickRuntimeDevice' : 'connectAgent.create.stepDevice')}
          </SectionLabel>
          {showEmpty ? (
            <Surface padded={false}>
              <Flexbox align={'center'} {...stylex.props(styles.emptyHero)} gap={10}>
                <span {...stylex.props(styles.heroIcon)}>
                  <Icon icon={LaptopIcon} size={ICON_SIZE.xxl} />
                </span>
                <Text fontSize={17} weight={600}>
                  {t(
                    draft
                      ? 'connectAgent.create.noRuntimeDevices'
                      : 'connectAgent.create.noDevices',
                  )}
                </Text>
                <Text style={{ maxWidth: 400 }} type={'secondary'}>
                  {t('connectAgent.create.noDevicesDesc')}
                </Text>
              </Flexbox>
              <div {...stylex.props(styles.emptyOptions)}>
                <div {...stylex.props(styles.emptyOption)}>
                  <span {...stylex.props(styles.emptyOptionIcon)}>
                    <Icon icon={Download} size={ICON_SIZE.xl} />
                  </span>
                  <Flexbox gap={3}>
                    <Text weight={500}>{t('connectAgent.create.downloadDesktop')}</Text>
                    <Text fontSize={12} type={'secondary'}>
                      {t('connectAgent.create.noDevicesDesktopHint')}
                    </Text>
                  </Flexbox>
                  <div {...stylex.props(styles.emptyOptionAction)}>
                    <a
                      href={DOWNLOAD_URL.default}
                      rel={'noreferrer'}
                      target={'_blank'}
                      {...stylex.props(styles.emptyOptionActionChild)}
                    >
                      <Button
                        icon={<Icon icon={Download} />}
                        style={{ width: '100%' }}
                        variant={'primary'}
                      >
                        {t('connectAgent.create.download')}
                      </Button>
                    </a>
                  </div>
                </div>
                <div {...stylex.props(styles.emptyOption)}>
                  <span {...stylex.props(styles.emptyOptionIcon)}>
                    <Icon icon={TerminalIcon} size={ICON_SIZE.xl} />
                  </span>
                  <Flexbox gap={3}>
                    <Text weight={500}>{t('connectAgent.create.connectCli')}</Text>
                    <Text fontSize={12} type={'secondary'}>
                      {t('connectAgent.create.noDevicesCliHint')}
                    </Text>
                  </Flexbox>
                  <div {...stylex.props(styles.emptyOptionAction)}>
                    <CommandLine
                      command={t('connectAgent.create.noDevicesCmd')}
                      xstyle={styles.emptyOptionActionChild}
                    />
                  </div>
                </div>
              </div>
              <Flexbox horizontal justify={'flex-end'} padding={8}>
                <Button
                  icon={<Icon icon={RefreshCw} />}
                  loading={isRefreshing}
                  size={'small'}
                  variant={'ghost'}
                  onClick={() => void refetchDevices()}
                >
                  {t('connectAgent.create.refresh')}
                </Button>
              </Flexbox>
            </Surface>
          ) : (
            <Flexbox gap={16}>
              {isDesktop && (
                <Flexbox gap={6}>
                  <SectionLabel>{t('connectAgent.create.thisDevice')}</SectionLabel>
                  <Surface padded={false}>
                    <DeviceRow
                      statusText={t('connectAgent.create.online')}
                      subtitle={t('connectAgent.create.localDeviceDesc')}
                      title={localLabel}
                      icon={
                        localRow ? (
                          getDeviceIcon(localRow.platform, ICON_SIZE.lg)
                        ) : (
                          <Icon icon={LaptopIcon} size={ICON_SIZE.lg} />
                        )
                      }
                      onClick={() => pickTarget({ kind: 'local' })}
                    />
                  </Surface>
                </Flexbox>
              )}
              {deviceListState !== 'empty' && (
                <Flexbox gap={6}>
                  <Flexbox horizontal align={'center'} justify={'space-between'}>
                    <SectionLabel>{t('connectAgent.create.connectedDevices')}</SectionLabel>
                    <Button
                      icon={<Icon icon={RefreshCw} />}
                      loading={isRefreshing}
                      size={'small'}
                      variant={'ghost'}
                      onClick={() => void refetchDevices()}
                    >
                      {t('connectAgent.create.refresh')}
                    </Button>
                  </Flexbox>
                  <Surface padded={false}>
                    {deviceListState === 'error' ? (
                      <AsyncError
                        error={deviceListError}
                        variant={'inline'}
                        onRetry={() => void refetchDevices()}
                      />
                    ) : deviceListState === 'loading' ? (
                      [96, 140, 112].map((width) => (
                        <SkeletonRow squareIcon key={width} width={width} />
                      ))
                    ) : (
                      [...available, ...(showOffline || available.length === 0 ? offline : [])].map(
                        (device) => {
                          const option = getScanDeviceOption(device);
                          return (
                            <DeviceRow
                              icon={getDeviceIcon(device.platform, ICON_SIZE.lg)}
                              key={device.deviceId}
                              offline={option.disabled}
                              statusText={t(option.label)}
                              subtitle={device.hostname || device.deviceId}
                              title={deviceLabel(device)}
                              onClick={() => pickTarget({ device, kind: 'device' })}
                            />
                          );
                        },
                      )
                    )}
                    {deviceListState === 'ready' && available.length > 0 && offline.length > 0 && (
                      <OfflineDevicesToggle
                        count={offline.length}
                        expanded={showOffline}
                        onToggle={() => setShowOffline((v) => !v)}
                      />
                    )}
                  </Surface>
                </Flexbox>
              )}
              {isDesktop && deviceListState === 'empty' && (
                <div {...stylex.props(styles.commandHint)}>
                  <Text type={'secondary'} {...stylex.props(styles.commandHintText)}>
                    {t('connectAgent.create.noDevicesCliHint')}
                  </Text>
                  <CommandLine command={t('connectAgent.create.noDevicesCmd')} />
                </div>
              )}
            </Flexbox>
          )}
          {draft && (
            <Button
              icon={<Icon icon={ArrowLeft} />}
              style={{ alignSelf: 'flex-start' }}
              variant={'ghost'}
              onClick={draft.onBack}
            >
              {t('connectAgent.create.back')}
            </Button>
          )}
        </Flexbox>
      );
    }

    // ── Step 2: auto-scanned agent inventory ──
    if (step === 1 && target) {
      const scanning = scanState.status === 'scanning';
      const selectHint = t(
        draft ? 'connectAgent.create.selectRuntime' : 'connectAgent.create.selectFirst',
      );
      const foundRows = inventory.filter(({ status }) => status?.available);
      // Keep the scanning list full height until the remaining probes settle.
      const skeletonCount = Math.max(1, SKELETON_WIDTHS.length - foundRows.length);
      const renderAgentRow = ({ provider, status }: (typeof inventory)[number]) => (
        <AgentScanRow
          key={provider.type}
          provider={provider}
          selected={selectedTypes.includes(provider.type)}
          status={status}
          subtitle={t(`connectAgent.providerDesc.${provider.type}`)}
          unavailableText={t('connectAgent.create.notInstalled')}
          onToggle={() => toggleType(provider)}
        />
      );

      // Rescan stays mounted (disabled while scanning) so nothing jumps when the scan settles.
      const rescanButton = scanState.status !== 'error' && (
        <Button
          disabled={scanning}
          icon={<Icon icon={RefreshCw} />}
          style={{ flex: 'none' }}
          variant={'secondary'}
          onClick={rescan}
        >
          {t('connectAgent.create.refresh')}
        </Button>
      );

      return (
        <Flexbox gap={8} paddingBlock={'0 8px'}>
          {/* Inline, the device select names the target, so it replaces the step line. */}
          {deviceInline && (!draft || listedDevices.length > 0) ? (
            <DeviceSwitch
              available={available}
              extra={rescanButton}
              localLabel={localLabel}
              localRow={localRow}
              offline={offline}
              target={target}
              onPick={pickTarget}
            />
          ) : (
            <Flexbox
              horizontal
              align={'center'}
              justify={'space-between'}
              style={{ minHeight: 28 }}
            >
              <SectionLabel>
                {t(draft ? 'connectAgent.create.runsOn' : 'connectAgent.create.stepAgents', {
                  device: targetLabel,
                })}
              </SectionLabel>
              {rescanButton}
            </Flexbox>
          )}

          {scanning && (
            <Flexbox gap={6}>
              <SectionLabel>{t('connectAgent.create.scanning')}</SectionLabel>
              <ScrollableAgentList>
                {/* Found agents show (and can be picked) while slower probes finish. */}
                {foundRows.map(renderAgentRow)}
                {Array.from({ length: skeletonCount }, (_, i) => (
                  <SkeletonRow key={i} width={SKELETON_WIDTHS[i % SKELETON_WIDTHS.length]} />
                ))}
              </ScrollableAgentList>
            </Flexbox>
          )}

          {scanState.status === 'error' && (
            <Alert
              showIcon
              description={scanState.error}
              message={t('connectAgent.create.scanFailed')}
              type={'error'}
              action={
                <Button size={'small'} onClick={rescan}>
                  {t('connectAgent.create.rescan')}
                </Button>
              }
            />
          )}

          {scanState.status === 'success' && (
            <Flexbox gap={6}>
              <SectionLabel>
                {detectedCount === 0
                  ? t('connectAgent.create.noneDetected')
                  : draft
                    ? selectHint
                    : t('connectAgent.create.detectedCount', { total: detectedCount })}
              </SectionLabel>
              <ScrollableAgentList>{inventory.map(renderAgentRow)}</ScrollableAgentList>
            </Flexbox>
          )}

          {!draft && detectedCount > 0 && <CreateVisibilityField state={visibilityState} />}

          {canSyncHistory && (
            <SyncHistoryCheckbox
              checked={syncHistory}
              disabled={creating}
              onChange={setSyncHistory}
            />
          )}

          {createError && (
            <Alert
              showIcon
              description={createError}
              message={t('connectAgent.create.createFailed')}
              type={'error'}
            />
          )}

          <Flexbox horizontal align={'center'} gap={8} justify={'space-between'}>
            {deviceInline && !draft ? (
              <span />
            ) : (
              <Button
                disabled={creating}
                icon={<Icon icon={ArrowLeft} />}
                variant={'ghost'}
                onClick={deviceInline ? draft?.onBack : () => setStep(0)}
              >
                {t('connectAgent.create.back')}
              </Button>
            )}
            <Flexbox horizontal align={'center'} gap={8}>
              {!draft && single && (
                <Button variant={'ghost'} onClick={goConfirm}>
                  {t('connectAgent.create.customizeName')}
                </Button>
              )}
              <Tooltip title={selectedProviders.length > 0 ? '' : selectHint}>
                <Button
                  disabled={selectedProviders.length === 0}
                  loading={creating}
                  variant={'primary'}
                  onClick={() => void handleCreate()}
                >
                  {draft
                    ? t('settingAgent.identity.create', { ns: 'setting' })
                    : selectedProviders.length === 0
                      ? t('connectAgent.create.connect')
                      : selectedProviders.length === 1
                        ? t('connectAgent.create.connectOne', { name: selectedProviders[0].title })
                        : t('connectAgent.create.connectMany', { total: selectedProviders.length })}
                </Button>
              </Tooltip>
            </Flexbox>
          </Flexbox>
        </Flexbox>
      );
    }

    // ── Step 3: confirm (optional customization, single-select only) ──
    if (step === 2 && single) {
      return (
        <Flexbox gap={16} paddingBlock={'16px 8px'}>
          <SectionLabel>
            {t(
              deviceInline
                ? 'connectAgent.create.stepConfirmInline'
                : 'connectAgent.create.stepConfirm',
            )}
          </SectionLabel>
          <Flexbox horizontal align={'center'} gap={12}>
            <single.brand.Avatar size={44} />
            <Flexbox flex={1}>
              <Input
                maxLength={60}
                placeholder={t('connectAgent.create.namePlaceholder')}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </Flexbox>
          </Flexbox>
          <TextArea
            autoSize={{ maxRows: 4, minRows: 2 }}
            maxLength={200}
            placeholder={t('connectAgent.create.descriptionPlaceholder')}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
          <Surface padded={false}>
            <div {...stylex.props(styles.row, styles.rowStatic)}>
              <div {...stylex.props(styles.iconBox)}>
                {target?.kind === 'device' ? (
                  getDeviceIcon(target.device.platform, ICON_SIZE.lg)
                ) : (
                  <Icon icon={LaptopIcon} size={ICON_SIZE.lg} />
                )}
              </div>
              <Flexbox flex={1} gap={1} style={{ minWidth: 0 }}>
                <Text fontSize={13}>
                  {t('connectAgent.create.runsOn', { device: targetLabel })}
                </Text>
                <Text fontSize={12} type={'secondary'}>
                  {single.title}
                  {singleVersion ? ` ${singleVersion}` : ''} ·{' '}
                  {t('connectAgent.create.detectedInScan')}
                </Text>
              </Flexbox>
              <Icon color={cssVar.colorSuccess} icon={CheckCircle2} size={ICON_SIZE.xs} />
            </div>
          </Surface>
          <CreateVisibilityField state={confirmVisibilityState} />
          {createError && (
            <Alert
              showIcon
              description={createError}
              message={t('connectAgent.create.createFailed')}
              type={'error'}
            />
          )}
          <Flexbox horizontal align={'center'} justify={'space-between'}>
            <Button icon={<Icon icon={ArrowLeft} />} variant={'ghost'} onClick={() => setStep(1)}>
              {t('connectAgent.create.back')}
            </Button>
            <Button
              disabled={!name.trim()}
              loading={creating}
              variant={'primary'}
              onClick={() => void handleCreate({ description, name })}
            >
              {t('connectAgent.create.connectOne', { name: single.title })}
            </Button>
          </Flexbox>
        </Flexbox>
      );
    }

    return null;
  },
);

ConnectAgentContent.displayName = 'ConnectAgentContent';

export const openConnectAgentModal = (options?: OpenConnectAgentModalOptions): ModalInstance => {
  // The done view promotes the result into the modal title ("N agents connected").
  const instance: ModalInstance = createModal({
    content: (
      <ConnectAgentContent {...options} onTitleChange={(title) => instance.update({ title })} />
    ),
    footer: null,
    maskClosable: true,
    styles: { content: { paddingBlockStart: 0 } },
    title: i18nT('connectAgent.create.title', { ns: 'chat' }),
    width: 520,
  });
  return instance;
};
