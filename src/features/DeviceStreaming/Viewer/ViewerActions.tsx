import { ICON_SIZE } from '@lobechat/const/iconSize';
import { ActionIcon, DropdownMenu, Flexbox, Icon, Tooltip } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import {
  ActivityIcon,
  ArrowLeftIcon,
  ClipboardCopyIcon,
  ClipboardIcon,
  ClipboardPasteIcon,
  HouseIcon,
  LayersIcon,
  LockIcon,
  RefreshCwIcon,
  Rotate3dIcon,
  ScanIcon,
  SmartphoneIcon,
  Volume1Icon,
  Volume2Icon,
  VolumeXIcon,
} from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { electronStylish } from '@/styles/electron';

import { keyRoute, publisherKeyboard } from './client/keyMapping';
import { preloadDeviceScene } from './client/loadDeviceScene';
import type { ViewerClient, ViewerSnapshot } from './client/ViewerClient';
import { isAndroidValue, isDesktopValue } from './client/viewerState';
import FoldAction from './FoldAction';
import KeyboardAction from './KeyboardAction';
import QualityAction from './QualityAction';

const ACTION_SIZE = { blockSize: 28, size: ICON_SIZE.md };

const styles = stylex.create({
  dot: { flex: 'none', width: '8px', height: '8px', marginInline: '6px', borderRadius: '50%' },
});

const dotTone = stylex.create({
  connected: { backgroundColor: cssVar.colorSuccess },
  connecting: { backgroundColor: cssVar.colorWarning },
  ended: { backgroundColor: cssVar.colorTextQuaternary },
  reconnecting: { backgroundColor: cssVar.colorWarning },
});

interface ViewerActionsProps {
  bodyShown?: boolean;
  /** The streamed device's name. */
  deviceName: string;
  foldable: boolean;
  onToggleBody: () => void;
  onToggleStats: () => void;
  snapshot: ViewerSnapshot;
  statsOpen: boolean;
  viewer: ViewerClient;
}

/** The title bar's controls right of the source picker. */
const ViewerActions = memo<ViewerActionsProps>((props) => {
  const {
    bodyShown,
    deviceName,
    foldable,
    onToggleBody,
    onToggleStats,
    snapshot,
    statsOpen,
    viewer,
  } = props;
  const { t } = useTranslation('device');
  const {
    clipboardBusy,
    clipboardSync,
    connection,
    modifierMode,
    quality,
    sound,
    sources,
    streaming,
  } = snapshot;
  const live = connection !== 'ended' && streaming !== undefined;
  const simulator = live && !isDesktopValue(streaming);
  const syncOffered = clipboardSync !== undefined && !simulator;
  const android = live && isAndroidValue(streaming);
  const route = keyRoute(viewer.keyboard, publisherKeyboard(sources?.platform));

  return (
    <Flexbox horizontal align={'center'} className={electronStylish.nodrag} gap={2}>
      {viewer.fitWindow && (
        <ActionIcon
          aria-label={t('streaming.fitWindow')}
          disabled={!live}
          icon={ScanIcon}
          size={ACTION_SIZE}
          title={t('streaming.fitWindow')}
          tooltipProps={{ placement: 'bottom' }}
          onClick={viewer.fitWindow}
        />
      )}
      <ActionIcon
        active={sound}
        aria-label={t(sound ? 'streaming.sound.on' : 'streaming.sound.off')}
        aria-pressed={sound}
        disabled={!live}
        icon={sound ? Volume2Icon : VolumeXIcon}
        size={ACTION_SIZE}
        title={t(sound ? 'streaming.sound.on' : 'streaming.sound.off')}
        tooltipProps={{ placement: 'bottom' }}
        onClick={() => viewer.setSound(!sound)}
      />
      <DropdownMenu
        placement={'bottomRight'}
        items={[
          {
            icon: <Icon icon={ClipboardPasteIcon} />,
            key: 'send',
            label: t('streaming.clipboard.send'),
            onClick: () => void viewer.sendClipboard(),
          },
          {
            icon: <Icon icon={ClipboardCopyIcon} />,
            key: 'fetch',
            label: t('streaming.clipboard.fetch'),
            onClick: () => viewer.fetchClipboard(),
          },
          ...(syncOffered
            ? [
                { type: 'divider' as const },
                {
                  checked: clipboardSync,
                  icon: <Icon icon={RefreshCwIcon} />,
                  key: 'sync',
                  label: t('streaming.clipboard.sync'),
                  onCheckedChange: (checked: boolean) => viewer.setClipboardSync(checked),
                  type: 'switch' as const,
                },
              ]
            : []),
        ]}
      >
        <ActionIcon
          active={live && syncOffered && clipboardSync}
          disabled={!live || clipboardBusy !== undefined}
          icon={ClipboardIcon}
          loading={clipboardBusy !== undefined}
          size={ACTION_SIZE}
          title={t('streaming.clipboard.title')}
          tooltipProps={{ placement: 'bottom' }}
        />
      </DropdownMenu>
      {android && (
        <>
          <ActionIcon
            icon={ArrowLeftIcon}
            size={ACTION_SIZE}
            title={t('streaming.keys.back')}
            tooltipProps={{ placement: 'bottom' }}
            onClick={() => viewer.pressButton('back')}
          />
          <ActionIcon
            icon={HouseIcon}
            size={ACTION_SIZE}
            title={t('streaming.keys.home')}
            tooltipProps={{ placement: 'bottom' }}
            onClick={() => viewer.pressButton('home')}
          />
          <ActionIcon
            icon={LayersIcon}
            size={ACTION_SIZE}
            title={t('streaming.keys.appSwitch')}
            tooltipProps={{ placement: 'bottom' }}
            onClick={() => viewer.pressButton('appSwitch')}
          />
        </>
      )}
      {simulator && bodyShown !== undefined && (
        <ActionIcon
          active={bodyShown}
          aria-label={t(bodyShown ? 'streaming.body.hide' : 'streaming.body.show')}
          aria-pressed={bodyShown}
          icon={Rotate3dIcon}
          size={ACTION_SIZE}
          title={t(bodyShown ? 'streaming.body.hide' : 'streaming.body.show')}
          tooltipProps={{ placement: 'bottom' }}
          onClick={onToggleBody}
          onMouseEnter={preloadDeviceScene}
        />
      )}
      {simulator && foldable && <FoldAction hinge={viewer.hinge} />}
      {simulator && (
        <DropdownMenu
          placement={'bottomRight'}
          items={[
            // A phone has Home in the title bar already.
            ...(android
              ? []
              : [
                  {
                    icon: <Icon icon={HouseIcon} />,
                    key: 'home',
                    label: t('streaming.keys.home'),
                    onClick: () => viewer.pressButton('home'),
                  },
                ]),
            {
              icon: <Icon icon={LockIcon} />,
              key: 'lock',
              label: t('streaming.keys.lock'),
              onClick: () => viewer.pressButton('lock'),
            },
            {
              icon: <Icon icon={Volume2Icon} />,
              key: 'volumeUp',
              label: t('streaming.keys.volumeUp'),
              onClick: () => viewer.pressButton('volumeUp'),
            },
            {
              icon: <Icon icon={Volume1Icon} />,
              key: 'volumeDown',
              label: t('streaming.keys.volumeDown'),
              onClick: () => viewer.pressButton('volumeDown'),
            },
          ]}
        >
          <ActionIcon
            icon={SmartphoneIcon}
            size={ACTION_SIZE}
            title={t('streaming.keys.title')}
            tooltipProps={{ placement: 'bottom' }}
          />
        </DropdownMenu>
      )}
      {live && (
        <KeyboardAction
          mode={modifierMode}
          route={route}
          onChange={(mode) => viewer.setModifierMode(mode)}
        />
      )}
      {quality && (
        <QualityAction
          deviceName={deviceName}
          disabled={!live || snapshot.consentPending}
          quality={quality}
          resizable={!simulator}
          scaleSupported={sources && sources.scale === true}
          supported={sources && sources.quality === true}
          onChange={(patch) => viewer.setQuality(patch)}
        />
      )}
      <ActionIcon
        active={statsOpen}
        aria-label={t(statsOpen ? 'streaming.stats.hide' : 'streaming.stats.show')}
        aria-pressed={statsOpen}
        icon={ActivityIcon}
        size={ACTION_SIZE}
        title={t(statsOpen ? 'streaming.stats.hide' : 'streaming.stats.show')}
        tooltipProps={{ placement: 'bottom' }}
        onClick={onToggleStats}
      />
      <Tooltip placement={'bottom'} title={t(`streaming.connection.${connection}`)}>
        <span
          aria-label={t(`streaming.connection.${connection}`)}
          role={'status'}
          {...stylex.props(styles.dot, dotTone[connection])}
        />
      </Tooltip>
    </Flexbox>
  );
});

ViewerActions.displayName = 'StreamViewerActions';

export default ViewerActions;
