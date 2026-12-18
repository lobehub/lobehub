import { ICON_DISPLAY_SIZE, ICON_SIZE } from '@lobechat/const/iconSize';
import { Alert, Button, Flexbox, Icon, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { Loader2Icon, MonitorOffIcon } from 'lucide-react';
import { memo, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import type { ViewerSnapshot } from './client/ViewerClient';
<<<<<<< HEAD
import LocalNetworkActions, { LOCAL_NETWORK_END_REASONS } from './LocalNetworkActions';
=======
>>>>>>> origin/main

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
    <Icon
      spin
      icon={Loader2Icon}
      size={ICON_SIZE.xxl}
      style={{ color: cssVar.colorTextTertiary }}
    />
    <Text className={stylex.props(styles.message).className} type={'secondary'}>
      {text}
    </Text>
  </Centered>
);

interface StageOverlayProps {
  closeLabel: string;
<<<<<<< HEAD
  deviceId?: string;
=======
>>>>>>> origin/main
  deviceName: string;
  onClose: () => void;
  snapshot: ViewerSnapshot;
}

/**
 * What covers the picture when there is none to show, or the user has to wait or act: connecting,
 * booting a Simulator, waiting for the Mac to allow the desktop, choosing a source, the session's
 * end. Errors about the chosen source sit in a banner above whatever is still streaming.
 */
<<<<<<< HEAD
const StageOverlay = memo<StageOverlayProps>(
  ({ closeLabel, deviceId, deviceName, onClose, snapshot }) => {
    const { t } = useTranslation('device');
    const { boot, connection, consentPending, endReason, error, hasPicture, selected, sources } =
      snapshot;

    const banner = (connection === 'reconnecting' || error) && connection !== 'ended' && (
      <div {...stylex.props(styles.banner)}>
        {connection === 'reconnecting' ? (
          <Alert showIcon title={t('streaming.status.reconnecting')} type={'warning'} />
        ) : (
          error && (
            <Alert
              showIcon
              description={error.code === 'unknown' ? error.message : undefined}
              title={t(`streaming.error.${error.code}`)}
              type={error.code === 'input_unavailable' ? 'warning' : 'error'}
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
          </Flexbox>
          <Flexbox horizontal gap={8} justify={'center'} wrap={'wrap'}>
            {endReason && LOCAL_NETWORK_END_REASONS.has(endReason) && (
              <LocalNetworkActions deviceId={deviceId} deviceName={deviceName} reason={endReason} />
            )}
            <Button onClick={onClose}>{closeLabel}</Button>
          </Flexbox>
        </Centered>
      );
    } else if (!sources) {
      center = <Waiting text={t('streaming.status.connecting', { name: deviceName })} />;
    } else if (boot?.state === 'booting') {
      const name = sources.simulators.find((simulator) => simulator.udid === boot.udid)?.name;
      center = (
        <Waiting
          overPicture={hasPicture}
          text={t('streaming.status.booting', { name: name ?? boot.udid })}
        />
      );
    } else if (consentPending) {
      center = <Waiting overPicture={hasPicture} text={t('streaming.status.consentPending')} />;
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
=======
const StageOverlay = memo<StageOverlayProps>(({ closeLabel, deviceName, onClose, snapshot }) => {
  const { t } = useTranslation('device');
  const { boot, connection, consentPending, endReason, error, hasPicture, selected, sources } =
    snapshot;

  const banner = (connection === 'reconnecting' || error) && connection !== 'ended' && (
    <div {...stylex.props(styles.banner)}>
      {connection === 'reconnecting' ? (
        <Alert showIcon title={t('streaming.status.reconnecting')} type={'warning'} />
      ) : (
        error && (
          <Alert
            showIcon
            description={error.code === 'unknown' ? error.message : undefined}
            title={t(`streaming.error.${error.code}`)}
            type={error.code === 'input_unavailable' ? 'warning' : 'error'}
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
            {t(`streaming.ended.${endReason ?? 'unknown'}`)}
          </Text>
        </Flexbox>
        <Button onClick={onClose}>{closeLabel}</Button>
      </Centered>
    );
  } else if (!sources) {
    center = <Waiting text={t('streaming.status.connecting', { name: deviceName })} />;
  } else if (boot?.state === 'booting') {
    const name = sources.simulators.find((simulator) => simulator.udid === boot.udid)?.name;
    center = (
      <Waiting
        overPicture={hasPicture}
        text={t('streaming.status.booting', { name: name ?? boot.udid })}
      />
    );
  } else if (consentPending) {
    center = <Waiting overPicture={hasPicture} text={t('streaming.status.consentPending')} />;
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
});
>>>>>>> origin/main

StageOverlay.displayName = 'StreamStageOverlay';

export default StageOverlay;
