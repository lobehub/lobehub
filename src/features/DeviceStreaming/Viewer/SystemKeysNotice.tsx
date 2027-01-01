import { ICON_SIZE } from '@lobechat/const/iconSize';
import { useWatchBroadcast } from '@lobechat/electron-client-ipc';
import { ActionIcon, Button, confirmModal, Flexbox, Icon, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { KeyboardIcon, XIcon } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { electronStreamingService } from '@/services/electron/streaming';

import type { ViewerSnapshot } from './client/ViewerClient';

const styles = stylex.create({
  panel: {
    position: 'absolute',
    insetBlockEnd: '12px',
    insetInlineStart: '50%',
    zIndex: 2,
    width: '360px',
    maxWidth: 'calc(100% - 24px)',
    padding: '12px',
    borderRadius: cssVar.borderRadiusLG,
    backgroundColor: cssVar.colorBgElevated,
    backgroundImage: 'none',
    boxShadow: cssVar.boxShadowSecondary,
    transform: 'translateX(-50%)',
  },
});

interface SystemKeysNoticeProps {
  deviceName: string;
  snapshot: ViewerSnapshot;
}

/**
 * Says so when this Mac keeps ⌘Tab and ⌘Space while streaming because LobeHub may not take them
 * from macOS, and leads to the permission. The main process reports it each time the window takes
 * the keyboard, so it goes away on its own once the permission is in place.
 */
const SystemKeysNotice = ({ deviceName, snapshot }: SystemKeysNoticeProps) => {
  const { t } = useTranslation('device');
  const [taken, setTaken] = useState<boolean>();
  const [dismissed, setDismissed] = useState(false);
  useWatchBroadcast('streamSystemKeysChanged', (state) => setTaken(state.taken));

  if (taken !== false || dismissed || snapshot.connection !== 'connected') return null;

  // Both permissions already allowed but not in effect yet: only a new process picks them up.
  const allow = async () => {
    if ((await electronStreamingService.openSystemKeysSettings()) !== 'restart') return;
    confirmModal({
      content: t('streaming.localNetwork.restartConfirm.content'),
      okText: t('streaming.localNetwork.restartConfirm.ok'),
      onOk: () => electronStreamingService.restartApp(),
      title: t('streaming.localNetwork.restartConfirm.title'),
    });
  };

  return (
    <Flexbox gap={8} role={'status'} {...stylex.props(styles.panel)}>
      <Flexbox horizontal align={'center'} gap={8}>
        <Icon
          icon={KeyboardIcon}
          size={ICON_SIZE.sm}
          style={{ color: cssVar.colorTextSecondary }}
        />
        <Text style={{ flex: 1 }} weight={600}>
          {t('streaming.systemKeys.title')}
        </Text>
        <ActionIcon
          icon={XIcon}
          size={'small'}
          title={t('streaming.systemKeys.dismiss')}
          onClick={() => setDismissed(true)}
        />
      </Flexbox>
      <Text fontSize={12} type={'secondary'}>
        {t('streaming.systemKeys.desc', { name: deviceName })}
      </Text>
      <Flexbox horizontal justify={'flex-end'}>
        <Button size={'small'} type={'primary'} onClick={() => void allow()}>
          {t('streaming.systemKeys.allow')}
        </Button>
      </Flexbox>
    </Flexbox>
  );
};

export default SystemKeysNotice;
