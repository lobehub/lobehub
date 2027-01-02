import { ICON_DISPLAY_SIZE, ICON_SIZE } from '@lobechat/const/iconSize';
import { Alert, Button, Flexbox, Icon, Spin, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { MonitorOffIcon } from 'lucide-react';
import { memo, type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { ViewerSnapshot } from './client/ViewerClient';
import { DISPLAY_SOURCE, isDesktopValue } from './client/viewerState';
import DesktopAccessGuide, { type DesktopAccess } from './DesktopAccessGuide';
import IdentityActions, { IDENTITY_END_REASONS } from './IdentityActions';
import LocalNetworkActions, { LOCAL_NETWORK_END_REASONS } from './LocalNetworkActions';

const styles = stylex.create({
  banner: {
    position: 'absolute',
    insetBlockStart: '8px',
    insetInline: '8px',
    zIndex: 2,
  },
  center: {
    position: 'absolute',
    inset: 0,
    zIndex: 1,
    padding: '24px',
    textAlign: 'center',
    backgroundColor: cssVar.colorBgLayout,
    backgroundImage: 'none',
  },
  /**
   * Over a picture that is still shown, e.g. while the Mac is asked to allow the desktop: the
   * picture stays faintly visible behind the theme's own surface, so the text keeps its contrast.
   */
  centerOverPicture: {
    backgroundColor: `color-mix(in srgb, ${cssVar.colorBgLayout} 85%, transparent)`,
  },
  message: { maxWidth: '320px' },
});

const Centered = ({ children, overPicture }: { children: ReactNode; overPicture?: boolean }) => (
  <Flexbox
    align={'center'}
    gap={12}
    justify={'center'}
    {...stylex.props(styles.center, overPicture && styles.centerOverPicture)}
  >
    {children}
  </Flexbox>
);

const Waiting = ({ overPicture, text }: { overPicture?: boolean; text: string }) => (
  <Centered overPicture={overPicture}>
    <Spin size={ICON_SIZE.xxl} style={{ color: cssVar.colorTextTertiary }} variant={'network'} />
    <Text className={stylex.props(styles.message).className} type={'secondary'}>
      {text}
    </Text>
  </Centered>
);

const missingAccess = ({
  consentPending,
  error,
  hasPicture,
}: ViewerSnapshot): DesktopAccess | undefined => {
  if (consentPending) return 'consent';
  if (hasPicture) return undefined;
  if (error?.code === 'consent_denied') return 'denied';
  return error?.code === 'screen_recording_denied' ? 'screenRecording' : undefined;
};

interface StageOverlayProps {
  closeLabel: string;
  deviceId?: string;
  deviceName: string;
  onClose: () => void;
  /** Asks the Mac for a source again, after it was refused or a permission was missing. */
  onReopenSource: (value: string) => void;
  snapshot: ViewerSnapshot;
}

/**
 * What covers the picture when there is none to show, or the user has to wait or act: connecting,
 * booting a Simulator, what to allow on the Mac to see its desktop, choosing a source, the
 * session's end. Errors about the chosen source sit in a banner above whatever is still streaming.
 */
const StageOverlay = memo<StageOverlayProps>(
  ({ closeLabel, deviceId, deviceName, onClose, onReopenSource, snapshot }) => {
    const { t } = useTranslation('device');
    const {
      boot,
      comparingCode,
      connection,
      endCode,
      endReason,
      error,
      hasPicture,
      identity,
      selected,
      sources,
      streaming,
      waiting,
    } = snapshot;
    const [unverifiedDismissed, setUnverifiedDismissed] = useState(false);
    const unverified = identity?.status === 'unsigned' && !unverifiedDismissed;
    const access = missingAccess(snapshot);
    const shown = streaming ?? selected;
    const viewOnly =
      error?.code === 'input_unavailable' && isDesktopValue(shown) ? shown : undefined;

    const bannerError = access ? undefined : error;
    const banner = (connection === 'reconnecting' || bannerError || unverified) &&
      connection !== 'ended' && (
        <div {...stylex.props(styles.banner)}>
          {connection === 'reconnecting' ? (
            <Alert showIcon title={t('streaming.status.reconnecting')} type={'warning'} />
          ) : !bannerError && unverified ? (
            <Alert
              closable
              showIcon
              description={t('streaming.identity.unverifiedDesc', { name: deviceName })}
              title={t('streaming.identity.unverified')}
              type={'warning'}
              onClose={() => setUnverifiedDismissed(true)}
            />
          ) : (
            bannerError && (
              <Alert
                showIcon
                title={t(`streaming.error.${bannerError.code}`)}
                type={bannerError.code === 'input_unavailable' ? 'warning' : 'error'}
                action={
                  viewOnly && {
                    label: t('streaming.access.retry'),
                    onClick: () => onReopenSource(viewOnly),
                  }
                }
                description={
                  viewOnly
                    ? t('streaming.access.accessibility.desc', { name: deviceName })
                    : bannerError.code === 'unknown'
                      ? bannerError.message
                      : undefined
                }
              />
            )
          )}
        </div>
      );

    let center: ReactNode = null;
    if (connection === 'ended') {
      center = (
        <Centered>
          <Icon
            icon={MonitorOffIcon}
            size={ICON_DISPLAY_SIZE.xs}
            style={{ color: cssVar.colorTextTertiary }}
          />
          <Flexbox gap={4}>
            <Text weight={600}>{t('streaming.ended.title')}</Text>
            <Text className={stylex.props(styles.message).className} type={'secondary'}>
              {t(`streaming.ended.${endReason ?? 'unknown'}`, { name: deviceName })}
            </Text>
            {endCode && (
              <Flexbox horizontal gap={4} justify={'center'}>
                <Text fontSize={12} type={'secondary'}>
                  {t('streaming.ended.code')}
                </Text>
                <Text code fontSize={12} type={'secondary'}>
                  {endCode}
                </Text>
              </Flexbox>
            )}
          </Flexbox>
          <Flexbox horizontal gap={8} justify={'center'} wrap={'wrap'}>
            {endReason && LOCAL_NETWORK_END_REASONS.has(endReason) && (
              <LocalNetworkActions deviceId={deviceId} deviceName={deviceName} reason={endReason} />
            )}
            {endReason && IDENTITY_END_REASONS.has(endReason) && (
              <IdentityActions deviceId={deviceId} deviceName={deviceName} onClose={onClose} />
            )}
            <Button onClick={onClose}>{closeLabel}</Button>
          </Flexbox>
        </Centered>
      );
    } else if (!sources) {
      center = (
        <Waiting
          text={
            waiting === 'remote_control_asking'
              ? t('streaming.status.remoteControlAsking', { name: deviceName })
              : t('streaming.status.connecting', { name: deviceName })
          }
        />
      );
    } else if (boot?.state === 'booting') {
      const name = sources.simulators.find((simulator) => simulator.udid === boot.udid)?.name;
      center = (
        <Waiting
          overPicture={hasPicture}
          text={t('streaming.status.booting', { name: name ?? boot.udid })}
        />
      );
    } else if (access) {
      center = (
        <Centered overPicture={hasPicture}>
          <DesktopAccessGuide
            access={access}
            code={comparingCode ? identity?.pairingCode : undefined}
            deviceName={deviceName}
            onRetry={() => onReopenSource(DISPLAY_SOURCE)}
          />
        </Centered>
      );
    } else if (!selected) {
      center = (
        <Centered>
          <Flexbox gap={4}>
            <Text type={'secondary'}>{t('streaming.status.chooseSource')}</Text>
            {sources.simulatorsUnavailableReason && (
              <Text fontSize={12} type={'secondary'}>
                {sources.simulatorsUnavailableReason}
              </Text>
            )}
          </Flexbox>
        </Centered>
      );
    } else if (!hasPicture && !error) {
      center = <Waiting text={t('streaming.status.waitingPicture')} />;
    }

    return (
      <>
        {center}
        {banner}
      </>
    );
  },
);

StageOverlay.displayName = 'StreamStageOverlay';

export default StageOverlay;
