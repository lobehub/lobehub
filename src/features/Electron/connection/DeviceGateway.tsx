import { type GatewayConnectionErrorCode, useWatchBroadcast } from '@lobechat/electron-client-ipc';
import {
  ActionIcon,
  Button,
  createStaticStyles,
  Flexbox,
  Popover,
  Switch,
  toast,
  Tooltip,
} from '@lobehub/ui';
import { HardDrive, SettingsIcon } from 'lucide-react';
import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import OwnDeviceLimitUpgrade from '@/business/client/features/OwnDeviceLimitUpgrade';
import { useActiveWorkspaceSlug } from '@/business/client/hooks/useActiveWorkspaceSlug';
import {
  getScopedConnectionCount,
  getWorkspaceConnectionState,
} from '@/features/DeviceManager/connectionCount';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { useDeviceList } from '@/store/device';
import { useElectronStore } from '@/store/electron';
import { electronSyncSelectors } from '@/store/electron/selectors';
import { useGlobalStore } from '@/store/global';
import { systemStatusSelectors } from '@/store/global/selectors';

import { useGatewayKeepAwake } from './useGatewayKeepAwake';

/** Why the last attempt ended, phrased with the next step. */
const ERROR_MESSAGE_KEYS = {
  auth_failed: 'gateway.error.authRejected',
  config_unavailable: 'gateway.error.configUnavailable',
  device_limit_reached: 'gateway.error.deviceLimitReached',
  invalid_gateway_url: 'gateway.error.invalidAddress',
  not_signed_in: 'gateway.error.notSignedIn',
} as const satisfies Record<GatewayConnectionErrorCode, string>;

const styles = createStaticStyles(({ css, cssVar }) => ({
  errorDot: css`
    position: absolute;
    inset-block-end: 0;
    inset-inline-end: 0;

    width: 8px;
    height: 8px;
    border: 1.5px solid ${cssVar.colorBgContainer};
    border-radius: 50%;

    background: ${cssVar.colorError};
  `,
  errorHint: css`
    font-size: 12px;
    line-height: 1.5;
    color: ${cssVar.colorError};
  `,
  greenDot: css`
    position: absolute;
    inset-block-end: 0;
    inset-inline-end: 0;

    width: 8px;
    height: 8px;
    border: 1.5px solid ${cssVar.colorBgContainer};
    border-radius: 50%;

    background: #52c41a;
  `,
  keepAwakeRow: css`
    margin-block-start: 4px;
    padding-block-start: 8px;
    border-block-start: 1px solid ${cssVar.colorBorderSecondary};
  `,
  keepAwakeTitle: css`
    font-size: 12px;
    color: ${cssVar.colorTextSecondary};
  `,
  popoverContent: css`
    width: 250px;
  `,
  scopeHint: css`
    font-size: 11px;
    line-height: 1.4;
    color: ${cssVar.colorTextDescription};
    white-space: nowrap;
  `,
  statusTitle: css`
    font-size: 13px;
    font-weight: 500;
    color: ${cssVar.colorText};
  `,
}));

interface DeviceGatewayProps {
  /** Keeps the status subscriptions running while a page claims the corner for its own actions. */
  hidden?: boolean;
  /** User preference; when off the icon only surfaces to report a failed connection. */
  showIndicator: boolean;
  workspaceScoped: boolean;
}

const DeviceGateway = memo<DeviceGatewayProps>(({ hidden, showIndicator, workspaceScoped }) => {
  const { t } = useTranslation('electron');
  const { t: tSetting } = useTranslation('setting');
  const navigate = useWorkspaceAwareNavigate();
  const { enabled: keepAwake, isLoading: keepAwakeLoading, setKeepAwake } = useGatewayKeepAwake();
  const [
    gatewayStatus,
    gatewayError,
    connectGateway,
    disconnectGateway,
    setGatewayConnectionState,
    useFetchGatewayStatus,
  ] = useElectronStore((s) => [
    s.gatewayConnectionStatus,
    s.gatewayConnectionError,
    s.connectGateway,
    s.disconnectGateway,
    s.setGatewayConnectionState,
    s.useFetchGatewayStatus,
  ]);

  useFetchGatewayStatus();
  useElectronStore((s) => s.useFetchGatewayDeviceInfo)();
  const gatewayDeviceInfo = useElectronStore((s) => s.gatewayDeviceInfo);
  const deviceList = useDeviceList();
  const devices = deviceList.data;

  useWatchBroadcast('gatewayConnectionStatusChanged', setGatewayConnectionState);

  const isConnected = gatewayStatus === 'connected';
  const isConnecting =
    gatewayStatus === 'authenticating' ||
    gatewayStatus === 'connecting' ||
    gatewayStatus === 'reconnecting';

  // Only the personal connection is toggled from here; workspace rows have their own status.
  const failure = !workspaceScoped && !isConnected && !isConnecting ? gatewayError : undefined;

  const [open, setOpen] = useState(false);

  // Surface a first-time proactive toast when a new machine is refused by the
  // plan cap: the titlebar icon alone is easy to miss, especially when hidden.
  const limitToastShownRef = useRef(false);
  useEffect(() => {
    if (failure?.code !== 'device_limit_reached') {
      limitToastShownRef.current = false;
      return;
    }
    if (limitToastShownRef.current) return;
    limitToastShownRef.current = true;

    toast.warning({
      actions: [
        {
          label: t('gateway.error.deviceLimitReachedAction'),
          onClick: () => navigate('/settings/devices?connect=1'),
          variant: 'primary',
        },
      ],
      description: t('gateway.error.deviceLimitReached'),
      title: t('gateway.error.deviceLimitReachedTitle'),
    });
  }, [failure?.code, navigate, t]);

  const openDeviceSettings = () => {
    setOpen(false);
    navigate(
      failure?.code === 'device_limit_reached'
        ? '/settings/devices?connect=1'
        : '/settings/devices',
    );
  };

  const handleSwitchChange = useCallback(
    async (checked: boolean) => {
      if (checked) {
        await connectGateway();
      } else {
        await disconnectGateway();
      }
    },
    [connectGateway, disconnectGateway],
  );

  const connectionCount = getScopedConnectionCount(
    devices,
    workspaceScoped ? 'workspace' : 'personal',
    workspaceScoped ? undefined : gatewayDeviceInfo?.deviceId,
  );
  const workspaceConnectionState = getWorkspaceConnectionState(deviceList);
  const scopeConnected = workspaceScoped ? workspaceConnectionState === 'connected' : isConnected;
  const connectionHint = workspaceScoped
    ? workspaceConnectionState === 'unavailable'
      ? t('gateway.workspaceStatusUnavailable')
      : workspaceConnectionState === 'connecting'
        ? t('gateway.statusConnecting')
        : workspaceConnectionState === 'connected'
          ? t('gateway.workspaceStatusConnections', { count: connectionCount })
          : t('gateway.workspaceStatusDisconnected')
    : isConnecting
      ? t('gateway.statusConnecting')
      : isConnected && connectionCount
        ? t('gateway.statusConnectedConnections', { count: connectionCount })
        : t(isConnected ? 'gateway.statusConnected' : 'gateway.statusDisconnected');

  const popoverContent = (
    <Flexbox className={styles.popoverContent} gap={4}>
      <Flexbox horizontal align="center" justify="space-between">
        <span className={styles.statusTitle}>{t('gateway.title')}</span>
        <Flexbox horizontal align="center" gap={6}>
          <ActionIcon
            aria-label={t('gateway.manageDevices')}
            icon={SettingsIcon}
            size="small"
            title={t('gateway.manageDevices')}
            onClick={openDeviceSettings}
          />
          {!workspaceScoped && (
            <Switch
              aria-label={t('gateway.enableConnection')}
              checked={isConnected || isConnecting}
              loading={isConnecting}
              size="small"
              onChange={handleSwitchChange}
            />
          )}
        </Flexbox>
      </Flexbox>
      <span className={styles.scopeHint}>{connectionHint}</span>
      {failure && (
        <Flexbox align="flex-start" gap={4}>
          <span className={styles.errorHint} title={failure.detail}>
            {t(ERROR_MESSAGE_KEYS[failure.code])}
          </span>
          <Flexbox horizontal gap={4}>
            {failure.code === 'device_limit_reached' && <OwnDeviceLimitUpgrade scope="personal" />}
            {failure.code !== 'not_signed_in' && failure.code !== 'invalid_gateway_url' && (
              <Button size="small" variant="text" onClick={() => void connectGateway()}>
                {t('gateway.retry')}
              </Button>
            )}
          </Flexbox>
        </Flexbox>
      )}
      {!workspaceScoped && (
        <Flexbox horizontal align="center" className={styles.keepAwakeRow} justify="space-between">
          <Tooltip title={tSetting('devices.keepAwake.desc')}>
            <span className={styles.keepAwakeTitle}>{tSetting('devices.keepAwake.title')}</span>
          </Tooltip>
          <Switch
            aria-label={tSetting('devices.keepAwake.title')}
            checked={!!keepAwake}
            disabled={keepAwakeLoading}
            size="small"
            onChange={(checked) => void setKeepAwake(checked)}
          />
        </Flexbox>
      )}
    </Flexbox>
  );

  if (hidden || (!showIndicator && !failure)) return null;

  return (
    <Popover
      arrow={false}
      content={popoverContent}
      open={open}
      placement="bottomRight"
      styles={{ content: { padding: 8 } }}
      trigger="click"
      onOpenChange={setOpen}
    >
      <div style={{ position: 'relative' }}>
        <ActionIcon
          icon={HardDrive}
          loading={isConnecting}
          size="small"
          title={t('gateway.title')}
          tooltipProps={{ placement: 'bottomRight' }}
        />
        {scopeConnected ? (
          <div className={styles.greenDot} />
        ) : (
          failure && <div className={styles.errorDot} />
        )}
      </div>
    </Popover>
  );
});

const DeviceGatewayWithAuth = memo<{ hidden?: boolean }>(({ hidden }) => {
  const isSyncActive = useElectronStore(electronSyncSelectors.isSyncActive);
  const activeWorkspaceSlug = useActiveWorkspaceSlug();
  const showIndicator = useGlobalStore(systemStatusSelectors.showDeviceGatewayIndicator);

  if (!isSyncActive) return null;

  return (
    <DeviceGateway
      hidden={hidden}
      showIndicator={showIndicator}
      workspaceScoped={!!activeWorkspaceSlug}
    />
  );
});

export default DeviceGatewayWithAuth;
