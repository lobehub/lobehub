'use client';

import { Alert, Block, Button, Flexbox, Icon, QRCode, Text, toast } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { ExternalLinkIcon, InfoIcon, QrCodeIcon, RefreshCwIcon, XIcon } from 'lucide-react';
import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import AsyncError from '@/components/AsyncError';
import QrCodeSketch from '@/components/Skeleton/Sketch/QrCode';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { usePermission } from '@/hooks/usePermission';
import { messengerService } from '@/services/messenger';
import { messengerActions } from '@/store/messenger';

import { getMessengerErrorMessage } from '../i18n';
import { MessengerPushSection } from './MessengerPush';
import {
  DetailLayout,
  IntegrationDetailSkeleton,
  useLinkActions,
  useMessengerData,
  UserAgentConnection,
} from './shared';

const QR_POLL_INTERVAL_MS = 2000;
const QR_SIZE = 220;
const QR_SLOT_SIZE = 240;

const styles = stylex.create({
  error: {
    alignItems: 'center',
    width: '100%',
  },
  qrSlot: {
    display: 'flex',
    flex: 'none',
    alignItems: 'center',
    justifyContent: 'center',
    width: `${QR_SLOT_SIZE}px`,
    height: `${QR_SLOT_SIZE}px`,
    padding: '9px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadiusLG,
    backgroundColor: cssVar.colorFillQuaternary,
    backgroundImage: 'none',
  },
  setup: {
    alignItems: 'center',
    paddingBlock: '32px',
    paddingInline: '20px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorder,
    borderRadius: cssVar.borderRadius,
  },
  status: {
    minHeight: '20px',
    fontSize: cssVar.fontSize,
    textAlign: 'center',
  },
  tips: {
    maxWidth: '480px',
    fontSize: cssVar.fontSize,
    textAlign: 'center',
  },
});

type QrState =
  | { stage: 'idle' }
  | { stage: 'loading' }
  | { message: string; stage: 'error' }
  | { qrCodePayload: string; stage: 'ready'; status: 'scaned' | 'wait' };

interface WechatQrSetupProps {
  autoStart?: boolean;
  disabled?: boolean;
  onCancel?: () => void;
  onConfirmed: () => Promise<void>;
}

const WechatQrSetup = memo<WechatQrSetupProps>(({ autoStart, disabled, onCancel, onConfirmed }) => {
  const { t } = useTranslation('messenger');
  const [state, setState] = useState<QrState>({ stage: 'idle' });
  const aliveRef = useRef(true);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const startedRef = useRef(false);

  const stopPolling = useCallback(() => {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = null;
  }, []);

  const start = useCallback(async () => {
    if (disabled) return;
    stopPolling();
    setState({ stage: 'loading' });

    try {
      const session = await messengerService.createWechatQrSession();
      if (!aliveRef.current) return;
      setState({ qrCodePayload: session.qrCodePayload, stage: 'ready', status: 'wait' });

      const poll = async (): Promise<void> => {
        if (!aliveRef.current) return;
        try {
          const result = await messengerService.pollWechatQrSession(session.sessionId);
          if (!aliveRef.current) return;

          if (result.status === 'confirmed') {
            stopPolling();
            await onConfirmed();
            return;
          }
          if (result.status === 'expired') {
            stopPolling();
            setState({ message: t('messenger.wechat.qr.expired'), stage: 'error' });
            return;
          }

          setState({
            qrCodePayload: session.qrCodePayload,
            stage: 'ready',
            status: result.status,
          });
          timerRef.current = setTimeout(poll, QR_POLL_INTERVAL_MS);
        } catch (error) {
          stopPolling();
          setState({
            message: getMessengerErrorMessage(error, t, 'messenger.wechat.error.pollFailed'),
            stage: 'error',
          });
        }
      };

      timerRef.current = setTimeout(poll, QR_POLL_INTERVAL_MS);
    } catch (error) {
      setState({
        message: getMessengerErrorMessage(error, t, 'messenger.wechat.error.qrUnavailable'),
        stage: 'error',
      });
    }
  }, [disabled, onConfirmed, stopPolling, t]);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      stopPolling();
    };
  }, [stopPolling]);

  useEffect(() => {
    if (!autoStart || startedRef.current) return;
    startedRef.current = true;
    void start();
  }, [autoStart, start]);

  const status =
    state.stage === 'ready'
      ? state.status === 'scaned'
        ? t('messenger.wechat.qr.scanned')
        : t('messenger.wechat.qr.waiting')
      : undefined;

  return (
    <Block className={stylex.props(styles.setup).className}>
      <Flexbox align="center" gap={12}>
        <div {...stylex.props(styles.qrSlot)}>
          {state.stage === 'idle' && (
            <Button
              disabled={disabled}
              icon={<Icon icon={QrCodeIcon} />}
              variant="primary"
              onClick={start}
            >
              {t('messenger.wechat.connectCta')}
            </Button>
          )}
          {state.stage === 'loading' && <QrCodeSketch size={QR_SIZE} />}
          {state.stage === 'ready' && (
            <QRCode
              aria-label={t('messenger.wechat.setupTitle')}
              bgColor="#fff"
              bordered={false}
              color="#000"
              size={QR_SIZE}
              value={state.qrCodePayload}
            />
          )}
          {state.stage === 'error' && (
            <Flexbox className={stylex.props(styles.error).className} gap={12}>
              <Alert showIcon message={state.message} type="warning" />
              <Button
                disabled={disabled}
                icon={<Icon icon={RefreshCwIcon} />}
                variant="primary"
                onClick={start}
              >
                {t('messenger.wechat.retry')}
              </Button>
            </Flexbox>
          )}
        </div>

        {state.stage === 'ready' && (
          <Text className={stylex.props(styles.status).className} type="secondary">
            {status}
          </Text>
        )}

        <Text className={stylex.props(styles.tips).className} type="secondary">
          <Icon icon={InfoIcon} style={{ marginInlineEnd: 4 }} />
          {t('messenger.wechat.qr.tip')}
        </Text>

        {onCancel && state.stage !== 'idle' && (
          <Button icon={<Icon icon={XIcon} />} variant="ghost" onClick={onCancel}>
            {t('messenger.wechat.cancelRescan')}
          </Button>
        )}
      </Flexbox>
    </Block>
  );
});
WechatQrSetup.displayName = 'MessengerWechatQrSetup';

export { WechatQrSetup };

interface WechatDetailProps {
  access?: {
    allowed?: boolean;
    blockedMessage?: string;
    requiredPlan?: 'paid';
  };
  name: string;
  onBack?: () => void;
}

const WechatDetail = memo<WechatDetailProps>(({ access, name, onBack }) => {
  const { t } = useTranslation('messenger');

  const navigate = useWorkspaceAwareNavigate();
  const { allowed: canCreate } = usePermission('create_content');
  const { allowed: canEdit } = usePermission('edit_own_content');
  const [rescanning, setRescanning] = useState(false);
  const data = useMessengerData('wechat');
  const { handleSetActive, handleUnlink } = useLinkActions({
    name,
    platform: 'wechat',
  });

  if (data.error && data.isInitialLoading)
    return <AsyncError error={data.error} variant="block" onRetry={data.mutate} />;
  if (data.isInitialLoading)
    return <IntegrationDetailSkeleton withNestedContent platform={'wechat'} />;

  const link = data.links[0];
  const installation = data.installations[0];
  const hasConnection = !!link && !!installation;
  const paidBlocked = access?.requiredPlan === 'paid' && access.allowed === false;
  const runtimeFailed = installation?.runtime?.status === 'failed';
  const sessionExpired = installation?.runtime?.errorCode === 'session_expired';

  const handleConfirmed = async () => {
    await messengerActions.refreshAfterConnect();
    setRescanning(false);
    toast.success(t('messenger.wechat.connected'));
  };

  const headerAction =
    hasConnection && !paidBlocked ? (
      <Button
        disabled={!canCreate || !canEdit}
        icon={<Icon icon={RefreshCwIcon} />}
        onClick={() => setRescanning(true)}
      >
        {t('messenger.wechat.rescan')}
      </Button>
    ) : null;

  return (
    <DetailLayout
      hasConnections
      headerAction={headerAction}
      name={name}
      platform="wechat"
      extraSections={
        !paidBlocked && hasConnection ? (
          <MessengerPushSection name={name} platform="wechat" />
        ) : undefined
      }
      sectionTitle={
        hasConnection ? t('messenger.detail.connections.title') : t('messenger.wechat.setupTitle')
      }
      onBack={onBack}
    >
      {paidBlocked ? (
        <>
          <Alert
            showIcon
            description={t('messenger.wechat.paidDescription')}
            type="info"
            message={
              <Flexbox horizontal align="center" gap={12} justify="space-between">
                <span>{t('messenger.wechat.paidTitle')}</span>
                <Button
                  icon={<Icon icon={ExternalLinkIcon} />}
                  size="small"
                  variant="primary"
                  onClick={() => navigate('/settings/plans')}
                >
                  {t('messenger.wechat.upgradeCta')}
                </Button>
              </Flexbox>
            }
          />
          {link && (
            <UserAgentConnection
              extraLabel={t('messenger.wechat.accountLabel')}
              link={link}
              onSetActive={(agentId) => handleSetActive(link.tenantId, agentId)}
              onUnlink={() => handleUnlink(link.tenantId)}
            />
          )}
        </>
      ) : (
        <>
          {(!hasConnection || rescanning) && (
            <WechatQrSetup
              autoStart={hasConnection && rescanning}
              disabled={!canCreate || !canEdit}
              onCancel={hasConnection ? () => setRescanning(false) : undefined}
              onConfirmed={handleConfirmed}
            />
          )}

          {runtimeFailed && hasConnection && (
            <Alert
              showIcon
              type="warning"
              description={
                sessionExpired
                  ? t('messenger.wechat.runtime.sessionExpiredDescription')
                  : t('messenger.wechat.runtime.failedDescription')
              }
              message={
                sessionExpired
                  ? t('messenger.wechat.runtime.sessionExpiredTitle')
                  : t('messenger.wechat.runtime.failedTitle')
              }
            />
          )}

          {link && !link.activeAgentId && (
            <Alert showIcon message={t('messenger.wechat.selectAgentHint')} type="info" />
          )}

          {link && (
            <UserAgentConnection
              extraLabel={t('messenger.wechat.accountLabel')}
              link={link}
              onSetActive={(agentId) => handleSetActive(link.tenantId, agentId)}
              onUnlink={() => handleUnlink(link.tenantId)}
            />
          )}
        </>
      )}
    </DetailLayout>
  );
});

WechatDetail.displayName = 'MessengerWechatDetail';

export default WechatDetail;
