'use client';

import { isDesktop } from '@lobechat/const';
import type {
  HeterogeneousAgentScanStatus,
  HeterogeneousAgentType,
  RemoteHeterogeneousAgentType,
} from '@lobechat/heterogeneous-agents';
import { isRemoteHeterogeneousType } from '@lobechat/heterogeneous-agents';
import type { DeviceListItem } from '@lobechat/types';
import { agentDisplayName } from '@lobechat/types';
import {
  Alert,
  Button,
  Checkbox,
  createModal,
  createStaticStyles,
  cssVar,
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
import { t as i18nT } from 'i18next';
import {
  ArrowLeft,
  CheckCircle2,
  Download,
  LaptopIcon,
  RefreshCw,
  ScanSearch,
  TerminalIcon,
} from 'lucide-react';
import { memo, type ReactNode, useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useActiveWorkspaceId } from '@/business/client/hooks/useActiveWorkspaceId';
import AsyncError from '@/components/AsyncError';
import CommandLine from '@/components/CommandLine';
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
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { deviceService } from '@/services/device';
import { useAgentStore } from '@/store/agent';
import { heteroAgentDefaultName } from '@/store/agent/utils/heteroAgentDefaultName';
import { isDevicePresenceUnknown, useDeviceList } from '@/store/device';
import { useHomeStore } from '@/store/home';
import { densityVars } from '@/styles/densityVars';

import { getDeviceListState, isListableDevice } from './deviceListState';
import { DeviceSwitch } from './DeviceSwitch';
import { persistWorkspaceDeviceOverrides, resolveConnectPlan } from './localTarget';
import type { ConnectableProvider, ConnectAgentProfile } from './providers';
import { buildConnectAgentConfig, CONNECTABLE_PROVIDERS } from './providers';
import type { ScanTarget } from './useAgentScan';
import { useAgentScan } from './useAgentScan';

const styles = createStaticStyles(({ css }) => ({
  agentListScrollbar: css`
    width: 2px;
    margin-block: 12px;
    margin-inline-end: 4px;
  `,
  agentListThumb: css`
    background: ${cssVar.colorFill};
  `,
  agentListViewport: css`
    overscroll-behavior: contain;
    max-height: min(50dvh, 400px);
  `,
  commandHint: css`
    display: flex;
    gap: ${densityVars.contentGap};
    align-items: center;
    justify-content: space-between;

    min-width: 0;
    padding-inline: 4px;

    > span {
      overflow: hidden;
      min-width: 0;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
  `,
  dot: css`
    flex: none;

    width: 8px;
    height: 8px;
    border-radius: 50%;

    background: ${cssVar.colorSuccess};
  `,
  dotOff: css`
    flex: none;

    width: 8px;
    height: 8px;
    border-radius: 50%;

    background: ${cssVar.colorTextQuaternary};
  `,
  emptyHero: css`
    padding-block: 24px;
    padding-inline: 24px;
    text-align: center;
    background: ${cssVar.colorFillQuaternary};
  `,
  emptyOption: css`
    display: flex;
    flex-direction: column;
    gap: 10px;
    align-items: flex-start;

    min-width: 0;
    min-height: 152px;
    padding: 18px;

    background: ${cssVar.colorBgContainer};
  `,
  emptyOptionAction: css`
    display: flex;
    align-items: center;

    width: 100%;
    min-height: 28px;
    margin-block-start: auto;

    > a,
    > div {
      width: 100%;
    }
  `,
  emptyOptions: css`
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 1px;

    border-block-start: 1px solid ${cssVar.colorBorderSecondary};

    background: ${cssVar.colorBorderSecondary};
  `,
  emptyOptionIcon: css`
    display: flex;
    flex: none;
    align-items: center;
    justify-content: center;

    width: 40px;
    height: 40px;
    border-radius: ${cssVar.borderRadius};

    color: ${cssVar.colorTextSecondary};

    background: ${cssVar.colorFillTertiary};
  `,
  heroIcon: css`
    display: flex;
    align-items: center;
    justify-content: center;

    width: 52px;
    height: 52px;
    border-radius: ${cssVar.borderRadiusLG};

    color: ${cssVar.colorText};

    background: ${cssVar.colorFillSecondary};
  `,
  iconBox: css`
    display: flex;
    flex: none;
    align-items: center;
    justify-content: center;

    width: 36px;
    height: 36px;
    border-radius: ${cssVar.borderRadius};

    background: ${cssVar.colorFillTertiary};
  `,
  mono: css`
    font-family: ${cssVar.fontFamilyCode};
    font-size: 12px;
    color: ${cssVar.colorTextTertiary};
  `,
  row: css`
    cursor: pointer;

    display: flex;
    gap: ${densityVars.contentGap};
    align-items: center;

    padding-block: ${densityVars.contentGap};
    padding-inline: ${densityVars.cardPadding};

    transition: background 0.15s;

    &:not(:last-child) {
      border-block-end: 1px solid ${cssVar.colorBorderSecondary};
    }

    &:hover {
      background: ${cssVar.colorFillTertiary};
    }
  `,
  rowDisabled: css`
    cursor: not-allowed;
    opacity: 0.5;

    &:hover {
      background: transparent;
    }
  `,
  rowStatic: css`
    cursor: default;

    &:hover {
      background: transparent;
    }
  `,
  skeletonBar: css`
    height: 10px;
    border-radius: 5px;
    background: ${cssVar.colorFillSecondary};
    animation: lobe-connect-agent-pulse 1.4s ease-in-out infinite;

    @keyframes lobe-connect-agent-pulse {
      50% {
        opacity: 0.45;
      }
    }
  `,
  skeletonCircle: css`
    flex: none;

    width: 32px;
    height: 32px;
    border-radius: 50%;

    background: ${cssVar.colorFillSecondary};

    animation: lobe-connect-agent-pulse 1.4s ease-in-out infinite;
  `,
  skeletonSquare: css`
    width: 36px;
    height: 36px;
    border-radius: ${cssVar.borderRadius};
  `,
}));

interface CreatedAgent {
  agentId: string;
  locationLabel: string;
  provider: ConnectableProvider;
  title: string;
  version?: string;
}

const SectionLabel = memo<{ children: ReactNode }>(({ children }) => (
  <Text fontSize={12} style={{ paddingInline: 4 }} type={'secondary'}>
    {children}
  </Text>
));

const SkeletonRow = memo<{ squareIcon?: boolean; width: number }>(({ squareIcon, width }) => (
  <div className={`${styles.row} ${styles.rowStatic}`}>
    <div
      className={
        squareIcon ? `${styles.skeletonCircle} ${styles.skeletonSquare}` : styles.skeletonCircle
      }
    />
    {/* Column height matches a real row's two-line text block so the
        scanning → done swap doesn't shift the modal */}
    <Flexbox flex={1} gap={10} justify={'center'} style={{ height: 42 }}>
      <div className={styles.skeletonBar} style={{ width }} />
      <div className={styles.skeletonBar} style={{ opacity: 0.6, width: width * 1.6 }} />
    </Flexbox>
  </div>
));

const ScrollableAgentList = memo<{ children: ReactNode }>(({ children }) => (
  <Surface padded={false}>
    <ScrollArea
      disableContentFit
      scrollFade
      scrollbarProps={{ className: styles.agentListScrollbar }}
      thumbProps={{ className: styles.agentListThumb }}
      viewportProps={{ className: styles.agentListViewport }}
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
    className={offline ? `${styles.row} ${styles.rowDisabled}` : styles.row}
    role={'button'}
    tabIndex={offline ? -1 : 0}
    onClick={offline ? undefined : onClick}
  >
    <div className={styles.iconBox}>{icon}</div>
    <Flexbox flex={1} gap={2} style={{ minWidth: 0 }}>
      <Text ellipsis strong>
        {title}
      </Text>
      <Text fontSize={12} type={'secondary'}>
        {subtitle}
      </Text>
    </Flexbox>
    <Flexbox horizontal align={'center'} gap={6} style={{ flex: 'none' }}>
      <div className={offline ? styles.dotOff : styles.dot} />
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
      className={available ? styles.row : `${styles.row} ${styles.rowDisabled}`}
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
          {status?.version && <span className={styles.mono}>{status.version}</span>}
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
      Partial<Record<RemoteHeterogeneousAgentType, ConnectAgentProfile>>
    >({});
    const [name, setName] = useState('');
    const [description, setDescription] = useState('');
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
    const onlineDevices = listedDevices.filter((d) => d.online);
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

    const inventory = useMemo(() => {
      if (scanState.status !== 'success' || !scanState.agents) return [];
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
          provider.kind === 'platform' &&
          isRemoteHeterogeneousType(provider.type) &&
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
        const profile = isRemoteHeterogeneousType(single.type) ? profiles[single.type] : undefined;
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
      const profile = isRemoteHeterogeneousType(single.type) ? profiles[single.type] : undefined;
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
                profile: isRemoteHeterogeneousType(provider.type)
                  ? profiles[provider.type]
                  : undefined,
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
        storeCreateAgent,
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
              <div className={`${styles.row} ${styles.rowStatic}`} key={agent.agentId}>
                <agent.provider.brand.Avatar size={32} />
                <Flexbox flex={1} gap={1} style={{ minWidth: 0 }}>
                  <Text strong fontSize={13}>
                    {agentDisplayName(agent)}
                  </Text>
                  <Text ellipsis fontSize={12} type={'secondary'}>
                    {agent.provider.title}
                    {agent.version ? ` ${agent.version}` : ''} · {agent.locationLabel}
                  </Text>
                </Flexbox>
                <div className={styles.dot} />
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
      const showEmpty =
        !isDesktop && !isRefreshing && !presencePending && onlineDevices.length === 0;

      return (
        <Flexbox gap={16} paddingBlock={'16px 8px'}>
          <SectionLabel>
            {t(draft ? 'connectAgent.create.pickRuntimeDevice' : 'connectAgent.create.stepDevice')}
          </SectionLabel>
          {showEmpty ? (
            <Surface padded={false}>
              <Flexbox align={'center'} className={styles.emptyHero} gap={10}>
                <span className={styles.heroIcon}>
                  <Icon icon={LaptopIcon} size={26} />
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
              <div className={styles.emptyOptions}>
                <div className={styles.emptyOption}>
                  <span className={styles.emptyOptionIcon}>
                    <Icon icon={Download} size={20} />
                  </span>
                  <Flexbox gap={3}>
                    <Text weight={500}>{t('connectAgent.create.downloadDesktop')}</Text>
                    <Text fontSize={12} type={'secondary'}>
                      {t('connectAgent.create.noDevicesDesktopHint')}
                    </Text>
                  </Flexbox>
                  <div className={styles.emptyOptionAction}>
                    <a href={DOWNLOAD_URL.default} rel={'noreferrer'} target={'_blank'}>
                      <Button
                        icon={<Icon icon={Download} size={14} />}
                        style={{ width: '100%' }}
                        variant={'primary'}
                      >
                        {t('connectAgent.create.download')}
                      </Button>
                    </a>
                  </div>
                </div>
                <div className={styles.emptyOption}>
                  <span className={styles.emptyOptionIcon}>
                    <Icon icon={TerminalIcon} size={20} />
                  </span>
                  <Flexbox gap={3}>
                    <Text weight={500}>{t('connectAgent.create.connectCli')}</Text>
                    <Text fontSize={12} type={'secondary'}>
                      {t('connectAgent.create.noDevicesCliHint')}
                    </Text>
                  </Flexbox>
                  <div className={styles.emptyOptionAction}>
                    <CommandLine command={t('connectAgent.create.noDevicesCmd')} />
                  </div>
                </div>
              </div>
              <Flexbox horizontal justify={'flex-end'} padding={8}>
                <Button
                  icon={<Icon icon={RefreshCw} size={13} />}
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
                          getDeviceIcon(localRow.platform, 18)
                        ) : (
                          <Icon icon={LaptopIcon} size={18} />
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
                      icon={<Icon icon={RefreshCw} size={13} />}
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
                        (device) => (
                          <DeviceRow
                            icon={getDeviceIcon(device.platform, 18)}
                            key={device.deviceId}
                            offline={!device.online}
                            subtitle={device.hostname || device.deviceId}
                            title={deviceLabel(device)}
                            statusText={
                              isDevicePresenceUnknown(device)
                                ? t('heteroAgent.executionTarget.presenceChecking')
                                : device.online
                                  ? t('connectAgent.create.online')
                                  : t('connectAgent.create.offline')
                            }
                            onClick={() => pickTarget({ device, kind: 'device' })}
                          />
                        ),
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
                <div className={styles.commandHint}>
                  <Text type={'secondary'}>{t('connectAgent.create.noDevicesCliHint')}</Text>
                  <CommandLine command={t('connectAgent.create.noDevicesCmd')} />
                </div>
              )}
            </Flexbox>
          )}
          {draft && (
            <Button
              icon={<Icon icon={ArrowLeft} size={14} />}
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

      // Rescan stays mounted (disabled while scanning) so nothing jumps when the scan settles.
      const rescanButton = !(scanState.status === 'success' && detectedCount === 0) &&
        scanState.status !== 'error' && (
          <Button
            disabled={scanning}
            icon={<Icon icon={RefreshCw} size={13} />}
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
                {[90, 70, 110, 80, 100, 75, 95]
                  .slice(0, CONNECTABLE_PROVIDERS.length)
                  .map((width, i) => (
                    <SkeletonRow key={i} width={width} />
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

          {scanState.status === 'success' && detectedCount === 0 && (
            <Flexbox align={'center'} gap={12} paddingBlock={24}>
              <Icon icon={ScanSearch} size={28} />
              <Text strong>{t('connectAgent.create.noneDetected')}</Text>
              <Text style={{ textAlign: 'center' }} type={'secondary'}>
                {t('connectAgent.create.noneDetectedHint')}
              </Text>
              <Button
                icon={<Icon icon={RefreshCw} size={13} />}
                variant={'primary'}
                onClick={rescan}
              >
                {t('connectAgent.create.rescanDevice')}
              </Button>
            </Flexbox>
          )}

          {scanState.status === 'success' && detectedCount > 0 && (
            <Flexbox gap={6}>
              <SectionLabel>
                {draft
                  ? selectHint
                  : t('connectAgent.create.detectedCount', { total: detectedCount })}
              </SectionLabel>
              <ScrollableAgentList>
                {inventory.map(({ provider, status }) => (
                  <AgentScanRow
                    key={provider.type}
                    provider={provider}
                    selected={selectedTypes.includes(provider.type)}
                    status={status}
                    subtitle={t(`connectAgent.providerDesc.${provider.type}`)}
                    unavailableText={t('connectAgent.create.notInstalled')}
                    onToggle={() => toggleType(provider)}
                  />
                ))}
              </ScrollableAgentList>
            </Flexbox>
          )}

          {!draft && scanState.status === 'success' && detectedCount > 0 && (
            <CreateVisibilityField state={visibilityState} />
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
                icon={<Icon icon={ArrowLeft} size={14} />}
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
            <div className={`${styles.row} ${styles.rowStatic}`}>
              <div className={styles.iconBox}>
                {target?.kind === 'device' ? (
                  getDeviceIcon(target.device.platform, 18)
                ) : (
                  <Icon icon={LaptopIcon} size={18} />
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
              <Icon color={cssVar.colorSuccess} icon={CheckCircle2} size={16} />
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
            <Button
              icon={<Icon icon={ArrowLeft} size={14} />}
              variant={'ghost'}
              onClick={() => setStep(1)}
            >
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
  // The done view promotes the result into the modal title ("N agents
  // connected") — content updates it through the instance, which only exists
  // after createModal returns, hence the holder indirection.
  const holder: { instance?: ModalInstance } = {};
  holder.instance = createModal({
    content: (
      <ConnectAgentContent
        {...options}
        onTitleChange={(title) => holder.instance?.update({ title })}
      />
    ),
    footer: null,
    maskClosable: true,
    styles: { content: { paddingBlockStart: 0 } },
    title: i18nT('connectAgent.create.title', { ns: 'chat' }),
    width: 520,
  });
  return holder.instance;
};
