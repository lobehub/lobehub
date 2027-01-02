'use client';

import { isDesktop } from '@lobechat/const';
import type { DeviceListItem, DeviceScope, DeviceVisibility } from '@lobechat/types';
import { duplicateNameIdFragments } from '@lobechat/utils/deviceLabel';
import {
  ActionIcon,
  Button,
  Empty,
  Flexbox,
  Icon,
  SearchBar,
  Segmented,
  Tabs,
  Text,
  Tooltip,
} from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import {
  ChevronRightIcon,
  CloudIcon,
  CodeXmlIcon,
  FolderCogIcon,
  GaugeIcon,
  LaptopIcon,
  LayoutGridIcon,
  ListIcon,
  type LucideIcon,
  MonitorDownIcon,
  MonitorUpIcon,
  RefreshCwIcon,
  SearchXIcon,
  ServerIcon,
  TerminalIcon,
  ZapIcon,
} from 'lucide-react';
import { memo, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import ManagedDeviceCreateEntry from '@/business/client/features/ManagedDeviceCreateEntry';
import ManagedDeviceMemberUsage from '@/business/client/features/ManagedDeviceMemberUsage';
import ManagedDeviceUsageSummary from '@/business/client/features/ManagedDeviceUsageSummary';
import { useManagedDeviceFeatured } from '@/business/client/hooks/useManagedDeviceFeatured';
import {
  refreshManagedDeviceQuota,
  useManagedDeviceQuota,
} from '@/business/client/hooks/useManagedDeviceQuota';
import { useWorkspaceAdminCloudDevices } from '@/business/client/hooks/useWorkspaceAdminCloudDevices';
import AsyncBoundary from '@/components/AsyncBoundary';
import VisibilityFilter from '@/components/VisibilityFilter';
import { ICON_DISPLAY_SIZE, ICON_SIZE } from '@/const/iconSize';
import SettingsPageActions from '@/features/Settings/features/SettingsPageActions';
import { useDeviceList } from '@/store/device';
import { useElectronStore } from '@/store/electron';
import { serverConfigSelectors, useServerConfigStore } from '@/store/serverConfig';
import { densityTokens } from '@/styles/density.stylex';

import DeviceCard from './DeviceCard';
import DeviceGrid from './DeviceGrid';
import DeviceList from './DeviceList';
import { getDeviceListBoundary } from './deviceListBoundary';
import DeviceListRow from './DeviceListRow';
import { type DeviceViewMode, useDeviceViewMode } from './deviceViewMode';
import { DeviceGridSkeleton, DeviceListSkeleton } from './Skeleton';
import {
  type DeviceTab,
  resolveDeviceTabs,
  resolveManagedQuotaPill,
  useDeviceListFilter,
} from './useDeviceListFilter';
import { isOwnDeviceQuotaFull, useOwnDeviceQuota } from './useOwnDeviceQuota';

const styles = stylex.create({
  // ─── Onboarding empty state ───
  badge: {
    paddingBlock: '1px',
    paddingInline: '8px',
    borderRadius: '999px',
    fontSize: cssVar.fontSizeSM,
    fontWeight: 500,
    color: cssVar.colorPrimary,
    backgroundColor: cssVar.colorPrimaryBg,
    backgroundImage: 'none',
  },
  capabilityCard: {
    padding: densityTokens['--lobe-density-card-padding'],
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadiusLG,
    backgroundColor: cssVar.colorBgContainer,
    backgroundImage: 'none',
  },
  capabilityGrid: {
    display: 'grid',
    gridTemplateColumns: {
      'default': 'repeat(3, minmax(0, 1fr))',
      '@media (max-width: 640px)': '1fr',
    },
    gap: '16px',
  },
  capabilityIcon: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: '36px',
    height: '36px',
    borderRadius: cssVar.borderRadius,
    color: cssVar.colorTextSecondary,
    backgroundColor: cssVar.colorFillTertiary,
    backgroundImage: 'none',
  },
  emptyCard: {
    overflow: 'hidden',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadiusLG,
    backgroundColor: cssVar.colorBgContainer,
    backgroundImage: 'none',
  },
  emptyHero: {
    paddingBlock: '40px',
    paddingInline: '32px',
    textAlign: 'center',
    backgroundColor: cssVar.colorFillQuaternary,
    backgroundImage: 'none',
  },
  heroIcon: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: '56px',
    height: '56px',
    borderRadius: cssVar.borderRadiusLG,
    color: cssVar.colorText,
    backgroundColor: cssVar.colorFillSecondary,
    backgroundImage: 'none',
  },
  option: {
    cursor: 'pointer',
    padding: '20px',
    backgroundColor: { 'default': cssVar.colorBgContainer, ':hover': cssVar.colorFillTertiary },
    backgroundImage: 'none',
    transition: {
      'default': 'background 0.15s ease',
      '@media (prefers-reduced-motion: reduce)': 'none',
    },
    outlineWidth: { 'default': null, ':focus-visible': '2px' },
    outlineStyle: { 'default': null, ':focus-visible': 'solid' },
    outlineColor: { 'default': null, ':focus-visible': cssVar.colorPrimary },
    outlineOffset: { 'default': null, ':focus-visible': '-2px' },
  },
  optionGrid: {
    display: 'grid',
    gridTemplateColumns: { 'default': '1fr 1fr', '@media (max-width: 640px)': '1fr' },
    gap: '1px',
    borderBlockStartWidth: '1px',
    borderBlockStartStyle: 'solid',
    borderBlockStartColor: cssVar.colorBorderSecondary,
    backgroundColor: cssVar.colorBorderSecondary,
    backgroundImage: 'none',
  },
  optionGridStandalone: {
    display: 'grid',
    gridTemplateColumns: { 'default': '1fr 1fr', '@media (max-width: 640px)': '1fr' },
    gap: '1px',
    backgroundColor: cssVar.colorBorderSecondary,
    backgroundImage: 'none',
  },
  optionIcon: {
    display: 'flex',
    flexShrink: 0,
    alignItems: 'center',
    justifyContent: 'center',
    width: '40px',
    height: '40px',
    borderRadius: cssVar.borderRadius,
    color: cssVar.colorTextSecondary,
    backgroundColor: cssVar.colorFillTertiary,
    backgroundImage: 'none',
  },
  secondaryRow: {
    padding: '20px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadiusLG,
    backgroundColor: cssVar.colorBgContainer,
    backgroundImage: 'none',
  },
  sectionCount: {
    paddingBlock: '1px',
    paddingInline: '6px',
    borderRadius: '999px',
    fontSize: cssVar.fontSizeSM,
    fontVariantNumeric: 'tabular-nums',
    fontWeight: 500,
    color: cssVar.colorTextSecondary,
    backgroundColor: cssVar.colorFillTertiary,
    backgroundImage: 'none',
  },
  sectionCountFull: {
    color: cssVar.colorWarningText,
    backgroundColor: cssVar.colorWarningBg,
  },
});

interface ConnectOptionProps {
  badge?: string;
  desc: string;
  icon: LucideIcon;
  onClick: () => void;
  title: string;
}

const ConnectOption = memo<ConnectOptionProps>(({ icon, title, desc, badge, onClick }) => (
  <Flexbox
    horizontal
    align={'flex-start'}
    className={stylex.props(styles.option).className}
    gap={16}
    role={'button'}
    tabIndex={0}
    onClick={onClick}
    onKeyDown={(e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        onClick();
      }
    }}
  >
    <span {...stylex.props(styles.optionIcon)}>
      <Icon icon={icon} size={ICON_SIZE.xl} />
    </span>
    <Flexbox flex={1} gap={4} style={{ minWidth: 0 }}>
      <Flexbox horizontal align={'center'} gap={8}>
        <Text weight={500}>{title}</Text>
        {badge && <span {...stylex.props(styles.badge)}>{badge}</span>}
      </Flexbox>
      <Text color={cssVar.colorTextTertiary} fontSize={12}>
        {desc}
      </Text>
    </Flexbox>
    <Icon
      icon={ChevronRightIcon}
      size={ICON_SIZE.md}
      style={{ color: cssVar.colorTextQuaternary }}
    />
  </Flexbox>
));

const Capabilities = memo(() => {
  const { t } = useTranslation('setting');
  const items: { desc: string; icon: LucideIcon; title: string }[] = [
    {
      desc: t('devices.capabilities.files.desc'),
      icon: FolderCogIcon,
      title: t('devices.capabilities.files.title'),
    },
    {
      desc: t('devices.capabilities.commands.desc'),
      icon: TerminalIcon,
      title: t('devices.capabilities.commands.title'),
    },
    {
      desc: t('devices.capabilities.tools.desc'),
      icon: ZapIcon,
      title: t('devices.capabilities.tools.title'),
    },
  ];
  return (
    <Flexbox gap={16}>
      <Text fontSize={12} type={'secondary'} weight={500}>
        {t('devices.capabilities.title')}
      </Text>
      <div {...stylex.props(styles.capabilityGrid)}>
        {items.map((cap) => (
          <Flexbox
            className={stylex.props(styles.capabilityCard).className}
            gap={12}
            key={cap.title}
          >
            <span {...stylex.props(styles.capabilityIcon)}>
              <Icon icon={cap.icon} size={ICON_SIZE.lg} />
            </span>
            <Flexbox gap={4}>
              <Text weight={500}>{cap.title}</Text>
              <Text color={cssVar.colorTextTertiary} fontSize={12}>
                {cap.desc}
              </Text>
            </Flexbox>
          </Flexbox>
        ))}
      </div>
    </Flexbox>
  );
});

interface DeviceManagerProps {
  /** Open the enrollment wizard (the modal is owned by the route). */
  onConnect: (tab?: 'cli' | 'desktop', visibility?: DeviceVisibility) => void;
  /** Open a device's detail page (the `devices/:sub` route is owned by the host). */
  onOpenDevice: (deviceId: string) => void;
  /** Which device pool this surface manages. */
  scope: DeviceScope;
}

/**
 * Device list shared by the personal (`/settings/devices`) and workspace
 * (`/:slug/settings/devices`) pages — toolbar (refresh + connect) above the
 * card grid / onboarding empty state, filtered to the given `scope`. In a
 * workspace, self-hosted devices split into shared servers (`own`, matching
 * the workspace own-device quota 1:1) and the caller's private devices
 * (`private`, unlimited). A card opens the device's detail page; the host owns
 * that route.
 */
const DeviceManager = memo<DeviceManagerProps>((props) => {
  const { onConnect, onOpenDevice, scope } = props;
  const { t } = useTranslation('setting');
  const isWorkspace = scope === 'workspace';
  // Only the entry that creates a managed device is a business feature. Managed
  // devices that already exist still list and open here.
  const showManagedDeviceCreate = useServerConfigStore(
    serverConfigSelectors.enableBusinessFeatures,
  );
  const managedFeatured = useManagedDeviceFeatured(scope);
  const isManagedFeatured = showManagedDeviceCreate && managedFeatured;

  // The device replica every device-listing surface reads (see `useDeviceList`):
  // a reload paints the persisted cards first, presence pending.
  const deviceList = useDeviceList();
  const { data, isValidating, error, mutate } = deviceList;
  // `listDevices` is workspace-aware and returns both scopes — keep each
  // surface to its own. In a workspace the server strips other members'
  // private devices from `listDevices` (keeping agents/pickers/CLI isolated);
  // workspace admins additionally see other members' private cloud devices
  // merged into this settings list strictly for quota/usage visibility and
  // limited governance (suspend/reclaim).
  const scopeDevices = useMemo(() => (data ?? []).filter((d) => d.scope === scope), [data, scope]);
  const adminCloudDevices = useWorkspaceAdminCloudDevices(scope, scopeDevices);
  const devices = useMemo(() => {
    if (!isWorkspace || adminCloudDevices.extraDevices.length === 0) return scopeDevices;
    const seenIds = new Set(scopeDevices.map((d) => d.deviceId));
    const extras = adminCloudDevices.extraDevices.filter((d) => !seenIds.has(d.deviceId));
    return extras.length > 0 ? [...scopeDevices, ...extras] : scopeDevices;
  }, [adminCloudDevices.extraDevices, isWorkspace, scopeDevices]);
  const {
    codingPlanCount,
    codingPlanDevices,
    isSearching,
    keyword,
    managedCount,
    managedDevices,
    ownCount,
    ownDevices,
    privateCount,
    privateDevices,
    setKeyword,
    setVisibilityFilter,
    visibilityFilter,
    visibleDevices,
  } = useDeviceListFilter(devices, { scope });
  // Computed over the whole list, so a filter never changes what a card shows.
  const idFragments = useMemo(() => duplicateNameIdFragments(devices), [devices]);
  const showSearch = devices.length >= 4 || isSearching;
  // Workspace managed cloud devices are always shared (`public`).
  const createVisibility: DeviceVisibility | undefined = isWorkspace ? 'public' : undefined;
  // A persisted copy with no row for this scope is not proof the pool is
  // empty: wait for the server (or its error) before showing onboarding.
  const boundary = getDeviceListBoundary(deviceList, devices.length === 0);

  // Preheat the own-device quota cache so opening the connect modal has zero
  // layout jump, and surface a compact usage ratio on the own-devices tab/toolbar.
  const { data: ownDeviceQuota } = useOwnDeviceQuota(isWorkspace ? 'workspace' : 'personal');
  const ownQuotaFull = isOwnDeviceQuotaFull(ownDeviceQuota);
  const hasOwnQuotaLimit = ownDeviceQuota?.limit !== null && ownDeviceQuota?.limit !== undefined;
  const managedDeviceQuota = useManagedDeviceQuota(scope, managedCount > 0);

  // The machine the user is on right now (desktop only) — personal pool only;
  // a workspace device is never "this machine" in the personal sense.
  const useFetchDeviceInfo = useElectronStore((s) => s.useFetchGatewayDeviceInfo);
  const gatewayDeviceInfo = useElectronStore((s) => s.gatewayDeviceInfo);
  useFetchDeviceInfo();
  const currentDeviceId = !isWorkspace && isDesktop ? gatewayDeviceInfo?.deviceId : undefined;

  // ─── Empty state: onboarding hero + connect options + capabilities ───
  // Now gated by AsyncBoundary so a *failed* device fetch renders a failure +
  // Retry instead of this "connect your first device" onboarding (which falsely
  // told the user they own no devices — ux Read §1.1 error-as-empty trap).
  // Workspace machines are headless (CLI-only enrollment), so that scope gets
  // a single primary button instead of the personal page's connect-method
  // cards + capabilities. The copy is pool-agnostic; only the hero icon forks
  // between the workspace (server) and personal (own machine) pages.
  const emptyState = isManagedFeatured ? (
    <Flexbox gap={24}>
      <ManagedDeviceCreateEntry placement={'empty'} scope={scope} visibility={createVisibility} />

      <Flexbox gap={12}>
        <Text fontSize={12} type={'secondary'} weight={500}>
          {t(isWorkspace ? 'workspaceSetting.devices.orConnectOwn' : 'devices.empty.orConnectOwn')}
        </Text>
        {isWorkspace ? (
          <Flexbox
            horizontal
            align={'center'}
            className={stylex.props(styles.secondaryRow).className}
            gap={16}
            justify={'space-between'}
            wrap={'wrap'}
          >
            <Flexbox horizontal align={'center'} flex={1} gap={16} style={{ minWidth: 220 }}>
              <span {...stylex.props(styles.optionIcon)}>
                <Icon icon={TerminalIcon} size={ICON_SIZE.xl} />
              </span>
              <Flexbox flex={1} gap={4} style={{ minWidth: 0 }}>
                <Text weight={500}>{t('devices.empty.methodCli.title')}</Text>
                <Text color={cssVar.colorTextTertiary} fontSize={12}>
                  {t('devices.empty.methodCli.desc')}
                </Text>
              </Flexbox>
            </Flexbox>
            <Button
              icon={<Icon icon={TerminalIcon} />}
              style={{ flex: 'none' }}
              variant={'outline'}
              onClick={() => onConnect('cli')}
            >
              {t('devices.empty.methodCli.title')}
            </Button>
          </Flexbox>
        ) : (
          <Flexbox className={stylex.props(styles.emptyCard).className}>
            <div {...stylex.props(styles.optionGridStandalone)}>
              <ConnectOption
                desc={t('devices.empty.methodDesktop.desc')}
                icon={MonitorDownIcon}
                title={t('devices.empty.methodDesktop.title')}
                onClick={() => onConnect('desktop')}
              />
              <ConnectOption
                desc={t('devices.empty.methodCli.desc')}
                icon={TerminalIcon}
                title={t('devices.empty.methodCli.title')}
                onClick={() => onConnect('cli')}
              />
            </div>
          </Flexbox>
        )}
      </Flexbox>

      {!isWorkspace && <Capabilities />}
    </Flexbox>
  ) : (
    <Flexbox gap={32}>
      <Flexbox className={stylex.props(styles.emptyCard).className}>
        <Flexbox align={'center'} className={stylex.props(styles.emptyHero).className} gap={12}>
          <span {...stylex.props(styles.heroIcon)}>
            <Icon icon={isWorkspace ? ServerIcon : MonitorDownIcon} size={ICON_DISPLAY_SIZE.xs} />
          </span>
          <Text fontSize={18} weight={600}>
            {t(isWorkspace ? 'workspaceSetting.devices.heroTitle' : 'devices.empty.title')}
          </Text>
          <Text style={{ maxWidth: 440 }} type={'secondary'}>
            {t(isWorkspace ? 'workspaceSetting.devices.heroDesc' : 'devices.empty.desc')}
          </Text>
          {isWorkspace && (
            <Button
              icon={<Icon icon={TerminalIcon} />}
              style={{ marginBlockStart: 8 }}
              variant={'primary'}
              onClick={() => onConnect('cli')}
            >
              {t('devices.empty.methodCli.title')}
            </Button>
          )}
          {showManagedDeviceCreate && (
            <ManagedDeviceCreateEntry
              placement={'empty'}
              scope={scope}
              visibility={createVisibility}
            />
          )}
        </Flexbox>

        {!isWorkspace && (
          <div {...stylex.props(styles.optionGrid)}>
            <ConnectOption
              badge={t('devices.empty.methodDesktop.badge')}
              desc={t('devices.empty.methodDesktop.desc')}
              icon={MonitorDownIcon}
              title={t('devices.empty.methodDesktop.title')}
              onClick={() => onConnect('desktop')}
            />
            <ConnectOption
              desc={t('devices.empty.methodCli.desc')}
              icon={TerminalIcon}
              title={t('devices.empty.methodCli.title')}
              onClick={() => onConnect('cli')}
            />
          </div>
        )}
      </Flexbox>

      {!isWorkspace && <Capabilities />}
    </Flexbox>
  );

  const isCurrent = (id: string) => !!currentDeviceId && id === currentDeviceId;

  // Tabs: Coding Plan devices get their own tab whenever present so the Cloud
  // tab stays 1:1 with the subscription quota; personal scope splits Cloud vs
  // Self-hosted when both exist; workspace scope also splits Self-hosted
  // (public, quota-counted) vs Personal (private, unlimited) once any
  // self-hosted device exists.
  const [pickedTab, setTab] = useState<DeviceTab>();
  const [viewMode, setViewMode] = useDeviceViewMode();
  const [usageRefreshKey, setUsageRefreshKey] = useState(0);
  const handleRefresh = () => {
    void mutate();
    void adminCloudDevices.refresh();
    setUsageRefreshKey((k) => k + 1);
    if (managedCount > 0 || (isWorkspace && isManagedFeatured)) void refreshManagedDeviceQuota();
  };
  const showUsageTab =
    showManagedDeviceCreate && (managedCount > 0 || (isWorkspace && isManagedFeatured));
  const { activeTab, availableTabs, hasTabs } = resolveDeviceTabs({
    codingPlanCount,
    managedCount,
    ownCount,
    pickedTab,
    privateCount,
    scope,
    showUsageTab,
  });
  const isUsageTab = activeTab === 'usage';
  // Self-hosted workspace tabs already partition by visibility; only managed
  // cloud tabs can mix public and private machines and need the visibility dropdown.
  const showVisibilityFilter =
    isWorkspace &&
    ((activeTab === 'cloud' && managedCount > 0) ||
      (activeTab === 'codingPlan' && codingPlanCount > 0));
  const connectVisibility: DeviceVisibility | undefined = isWorkspace
    ? activeTab === 'own'
      ? 'public'
      : 'private'
    : undefined;
  const showCloud = activeTab === 'cloud' && managedDevices.length > 0;
  const showCodingPlan = activeTab === 'codingPlan' && codingPlanDevices.length > 0;
  const showOwn = activeTab === 'own' && ownDevices.length > 0;
  const showPrivate = activeTab === 'private' && privateDevices.length > 0;

  const hasCloudTab = availableTabs.includes('cloud');
  const hasOwnTab = availableTabs.includes('own') || availableTabs.includes('private');
  const showCloudCreateAction =
    showManagedDeviceCreate &&
    (!isManagedFeatured || devices.length > 0) &&
    (!hasTabs || activeTab === 'cloud' || (!hasCloudTab && !isUsageTab));
  const showConnectAction =
    !hasTabs || activeTab === 'own' || activeTab === 'private' || (!hasOwnTab && !isUsageTab);

  const showViewToggle = !isUsageTab && devices.length > 0;

  // Workspace machines are headless, so that pool enrolls through the CLI
  // only; the personal wizard also offers the desktop app.
  const renderActions = (size?: 'small') => (
    <Flexbox
      horizontal
      align={'center'}
      gap={8}
      justify={'flex-end'}
      style={{ flex: 'none', maxWidth: '100%' }}
      wrap={'wrap'}
    >
      {showCloudCreateAction && (
        <ManagedDeviceCreateEntry
          placement={'toolbar'}
          scope={scope}
          size={size}
          visibility={createVisibility}
        />
      )}
      {showConnectAction &&
        (isWorkspace ? (
          <Button
            icon={<Icon icon={TerminalIcon} />}
            size={size}
            variant={showCloudCreateAction && isManagedFeatured ? 'outline' : 'primary'}
            onClick={() => onConnect('cli', connectVisibility)}
          >
            {t('devices.empty.methodCli.title')}
          </Button>
        ) : (
          <Button
            icon={<Icon icon={MonitorUpIcon} />}
            size={size}
            variant={showCloudCreateAction && isManagedFeatured ? 'outline' : 'primary'}
            onClick={() => onConnect()}
          >
            {t('devices.connectWizard.button')}
          </Button>
        ))}
      {showViewToggle && (
        <Segmented
          size={size}
          value={viewMode}
          options={[
            { icon: LayoutGridIcon, title: t('devices.view.card'), value: 'card' },
            { icon: ListIcon, title: t('devices.view.list'), value: 'list' },
          ].map(({ icon: ViewIcon, title, value }) => ({
            label: (
              <Tooltip title={title}>
                <Flexbox
                  align={'center'}
                  aria-label={title}
                  height={'100%'}
                  justify={'center'}
                  style={{ paddingInline: 2 }}
                >
                  <ViewIcon size={ICON_SIZE.md} />
                </Flexbox>
              </Tooltip>
            ),
            value,
          }))}
          onChange={(value) => setViewMode(value as DeviceViewMode)}
        />
      )}
      {/* Last, as on the subscription accounts page: refreshing is secondary to
          adding a device. */}
      <ActionIcon
        icon={RefreshCwIcon}
        loading={isValidating}
        size={size}
        // A row that runs short of width shrinks its children; the icon keeps its square.
        style={{ flex: 'none' }}
        title={t('devices.actions.refresh')}
        onClick={handleRefresh}
      />
    </Flexbox>
  );

  const activeTabHint =
    activeTab === 'cloud'
      ? t('devices.sections.cloudHint')
      : activeTab === 'codingPlan'
        ? t('devices.sections.codingPlanHint')
        : undefined;

  const filterBar = !isUsageTab && (showSearch || showVisibilityFilter) && (
    <Flexbox
      horizontal
      align={'center'}
      gap={12}
      justify={'space-between'}
      width={'100%'}
      wrap={'wrap'}
    >
      <Flexbox horizontal align={'center'} gap={8} style={{ maxWidth: '100%' }} wrap={'wrap'}>
        {showSearch && (
          <SearchBar
            allowClear
            aria-label={t('devices.search.placeholder')}
            placeholder={t('devices.search.placeholder')}
            style={{ maxWidth: '100%', width: 240 }}
            value={keyword}
            variant={'filled'}
            onInputChange={setKeyword}
          />
        )}
        {showVisibilityFilter && (
          <VisibilityFilter value={visibilityFilter} onChange={setVisibilityFilter} />
        )}
      </Flexbox>
      {hasTabs && activeTabHint && (
        <Text color={cssVar.colorTextTertiary} fontSize={12}>
          {activeTabHint}
        </Text>
      )}
    </Flexbox>
  );

  // Tab counts follow search (and cloud visibility filter) so the user sees
  // which tab holds the matches; otherwise quota-capped tabs show `used/limit`.
  const isFilteringCloud = isSearching || (isWorkspace && visibilityFilter !== 'all');
  const ownTabCountLabel =
    !isSearching && hasOwnQuotaLimit
      ? `${ownDeviceQuota.count}/${ownDeviceQuota.limit}`
      : ownDevices.length;
  const cloudQuotaPill = resolveManagedQuotaPill({
    filteredCount: managedDevices.length,
    isFiltering: isFilteringCloud,
    quota: managedDeviceQuota,
  });
  const privateTabCountLabel = privateDevices.length;

  const ownTabTooltip = isWorkspace
    ? hasOwnQuotaLimit
      ? ownQuotaFull
        ? t('devices.ownQuota.workspacePillFullHint')
        : t('devices.ownQuota.workspacePillHint', {
            count: ownDeviceQuota.count,
            limit: ownDeviceQuota.limit,
          })
      : undefined
    : ownQuotaFull
      ? t('devices.ownQuota.pillFullHint')
      : undefined;

  const tabItems = availableTabs.map((tabKey) => {
    if (tabKey === 'cloud') {
      return {
        icon: <Icon icon={CloudIcon} />,
        key: 'cloud',
        label: (
          <Tooltip
            title={
              cloudQuotaPill.full
                ? t('devices.sections.cloudQuotaFullHint')
                : t('devices.sections.cloudHint')
            }
          >
            <Flexbox horizontal align={'center'} gap={6}>
              {t('devices.sections.cloud')}
              <span
                {...stylex.props(
                  styles.sectionCount,
                  cloudQuotaPill.full && styles.sectionCountFull,
                )}
              >
                {cloudQuotaPill.label}
              </span>
            </Flexbox>
          </Tooltip>
        ),
      };
    }

    if (tabKey === 'codingPlan') {
      return {
        icon: <Icon icon={CodeXmlIcon} />,
        key: 'codingPlan',
        label: (
          <Tooltip title={t('devices.sections.codingPlanHint')}>
            <Flexbox horizontal align={'center'} gap={6}>
              {t('devices.sections.codingPlan')}
              <span {...stylex.props(styles.sectionCount)}>{codingPlanDevices.length}</span>
            </Flexbox>
          </Tooltip>
        ),
      };
    }

    if (tabKey === 'own') {
      return {
        icon: <Icon icon={isWorkspace ? ServerIcon : LaptopIcon} />,
        key: 'own',
        label: (
          <Tooltip title={ownTabTooltip}>
            <Flexbox horizontal align={'center'} gap={6}>
              {t(isWorkspace ? 'workspaceSetting.devices.sections.own' : 'devices.sections.own')}
              <span
                {...stylex.props(
                  styles.sectionCount,
                  ownQuotaFull && !isSearching && styles.sectionCountFull,
                )}
              >
                {ownTabCountLabel}
              </span>
            </Flexbox>
          </Tooltip>
        ),
      };
    }

    if (tabKey === 'private') {
      return {
        icon: <Icon icon={LaptopIcon} />,
        key: 'private',
        label: (
          <Tooltip title={t('workspaceSetting.devices.sections.privateHint')}>
            <Flexbox horizontal align={'center'} gap={6}>
              {t('workspaceSetting.devices.sections.private')}
              <span {...stylex.props(styles.sectionCount)}>{privateTabCountLabel}</span>
            </Flexbox>
          </Tooltip>
        ),
      };
    }

    return {
      icon: <Icon icon={GaugeIcon} />,
      key: 'usage',
      label: t('devices.sections.usage'),
    };
  });

  const tabs = hasTabs && (
    // Tabs fills its parent; sized to its content the toolbar actions stay on its row.
    <div style={{ flex: '0 1 auto', maxWidth: '100%', minWidth: 0, overflowX: 'auto' }}>
      <Tabs activeKey={activeTab} items={tabItems} onChange={(key) => setTab(key as DeviceTab)} />
    </div>
  );

  // How many devices the filter leaves, on the left of the toolbar, as the
  // subscription accounts summary does.
  const toolbar = (
    <Flexbox
      horizontal
      align={'center'}
      gap={12}
      justify={'space-between'}
      width={'100%'}
      wrap={'wrap'}
    >
      {tabs || (
        <Text fontSize={13} type={'secondary'}>
          {devices.length > 0 && t('devices.summary', { count: visibleDevices.length })}
        </Text>
      )}
      {renderActions()}
    </Flexbox>
  );

  // The settings frame already draws a page-actions row, so the toolbar fills it:
  // the tabs stay on the row of the actions there too. Without tabs only the
  // actions go in. Hosts without that row (workspace settings, mobile) draw the
  // toolbar in place.
  const toolbarSlot = (
    <SettingsPageActions fallback={toolbar}>{tabs ? toolbar : renderActions()}</SettingsPageActions>
  );

  const renderDeviceCard = (device: DeviceListItem) => {
    const adminGovernance = adminCloudDevices.governanceByDeviceId.get(device.deviceId);
    return (
      <DeviceCard
        adminGovernance={adminGovernance}
        device={device}
        idFragment={idFragments.get(device.deviceId)}
        isCurrent={isCurrent(device.deviceId)}
        key={device.deviceId}
        onOpen={adminGovernance?.governanceOnly ? undefined : () => onOpenDevice(device.deviceId)}
      />
    );
  };
  const renderDeviceRow = (device: DeviceListItem) => {
    const adminGovernance = adminCloudDevices.governanceByDeviceId.get(device.deviceId);
    return (
      <DeviceListRow
        adminGovernance={adminGovernance}
        device={device}
        idFragment={idFragments.get(device.deviceId)}
        isCurrent={isCurrent(device.deviceId)}
        key={device.deviceId}
        showEnroller={isWorkspace}
        onOpen={adminGovernance?.governanceOnly ? undefined : () => onOpenDevice(device.deviceId)}
      />
    );
  };
  const companionCard = isManagedFeatured && !isSearching && (
    <ManagedDeviceCreateEntry
      key={managedCount}
      placement={'card'}
      scope={scope}
      visibility={createVisibility}
    />
  );
  const companionBanner = isManagedFeatured && !isSearching && (
    <ManagedDeviceCreateEntry
      key={managedCount}
      placement={'banner'}
      scope={scope}
      visibility={createVisibility}
    />
  );

  const renderDeviceCollection = (items: DeviceListItem[], includeCompanion = false) =>
    viewMode === 'list' ? (
      <Flexbox gap={12}>
        <DeviceList showEnroller={isWorkspace}>{items.map(renderDeviceRow)}</DeviceList>
        {includeCompanion && companionBanner}
      </Flexbox>
    ) : (
      <DeviceGrid>
        {items.map(renderDeviceCard)}
        {includeCompanion && companionCard}
      </DeviceGrid>
    );

  const usagePanel = (
    <Flexbox data-testid={'device-usage-tab-panel'} gap={16}>
      <ManagedDeviceUsageSummary refreshKey={usageRefreshKey} scope={scope} />
      <ManagedDeviceMemberUsage refreshKey={usageRefreshKey} scope={scope} />
    </Flexbox>
  );

  const list = isUsageTab ? (
    usagePanel
  ) : (
    <AsyncBoundary
      data={boundary.data}
      empty={emptyState}
      error={error}
      errorVariant={'block'}
      isEmpty={devices.length === 0}
      isLoading={boundary.isLoading}
      loading={
        viewMode === 'list' ? (
          <DeviceListSkeleton showEnroller={isWorkspace} />
        ) : (
          <DeviceGridSkeleton />
        )
      }
      onRetry={() => mutate()}
    >
      {showCloud || showCodingPlan || showOwn || showPrivate ? (
        <Flexbox gap={16}>
          {showCloud && (
            <Flexbox gap={12}>
              {!hasTabs && (
                <Flexbox horizontal align={'center'} gap={8} justify={'space-between'}>
                  <Text color={cssVar.colorTextTertiary} fontSize={12}>
                    {t('devices.sections.cloudHint')}
                  </Text>
                  {cloudQuotaPill.hasLimit && !isFilteringCloud && (
                    <span
                      {...stylex.props(
                        styles.sectionCount,
                        cloudQuotaPill.full && styles.sectionCountFull,
                      )}
                    >
                      {cloudQuotaPill.label}
                    </span>
                  )}
                </Flexbox>
              )}
              {renderDeviceCollection(managedDevices, true)}
            </Flexbox>
          )}

          {showCodingPlan && (
            <Flexbox gap={12}>
              {!hasTabs && (
                <Text color={cssVar.colorTextTertiary} fontSize={12}>
                  {t('devices.sections.codingPlanHint')}
                </Text>
              )}
              {renderDeviceCollection(codingPlanDevices)}
            </Flexbox>
          )}

          {showOwn && renderDeviceCollection(ownDevices, managedCount === 0)}

          {showPrivate && renderDeviceCollection(privateDevices, managedCount === 0)}
        </Flexbox>
      ) : isSearching ? (
        // A search miss offers the way back, not the onboarding "no devices".
        <Empty
          action={<Button onClick={() => setKeyword('')}>{t('devices.search.clear')}</Button>}
          description={t('devices.search.empty', { keyword: keyword.trim() })}
          icon={SearchXIcon}
          style={{ paddingBlock: 48 }}
        />
      ) : activeTab === 'cloud' || activeTab === 'codingPlan' ? (
        <Empty
          description={t('visibilityFilter.empty', { ns: 'common' })}
          style={{ paddingBlock: 48 }}
        />
      ) : activeTab === 'own' ? (
        <Empty
          description={t('workspaceSetting.devices.emptyOwn')}
          icon={ServerIcon}
          style={{ paddingBlock: 48 }}
          action={
            <Button icon={<Icon icon={TerminalIcon} />} onClick={() => onConnect('cli', 'public')}>
              {t('devices.empty.methodCli.title')}
            </Button>
          }
        />
      ) : (
        <Empty
          description={t('workspaceSetting.devices.emptyPrivate')}
          icon={LaptopIcon}
          style={{ paddingBlock: 48 }}
          action={
            <Button icon={<Icon icon={TerminalIcon} />} onClick={() => onConnect('cli', 'private')}>
              {t('devices.empty.methodCli.title')}
            </Button>
          }
        />
      )}
    </AsyncBoundary>
  );

  return (
    <Flexbox gap={16}>
      {toolbarSlot}
      {filterBar}
      {list}
    </Flexbox>
  );
});

DeviceManager.displayName = 'DeviceManager';

export default DeviceManager;
