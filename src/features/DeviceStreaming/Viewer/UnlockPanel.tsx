import { ICON_SIZE } from '@lobechat/const/iconSize';
import { Button, Checkbox, Flexbox, Icon, InputPassword, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { Loader2Icon, LockIcon } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { ViewerClient, ViewerSnapshot } from './client/ViewerClient';
import { type UnlockFailure, useScreenUnlock } from './useScreenUnlock';

const styles = stylex.create({
  panel: {
    position: 'absolute',
    insetBlockStart: '12px',
    insetInlineStart: '50%',
    zIndex: 3,
    width: '320px',
    maxWidth: 'calc(100% - 24px)',
    padding: '12px',
    borderRadius: cssVar.borderRadiusLG,
    backgroundColor: cssVar.colorBgElevated,
    backgroundImage: 'none',
    boxShadow: cssVar.boxShadowSecondary,
    transform: 'translateX(-50%)',
  },
});

const FAILURE_KEY = {
  not_allowed: 'streaming.unlock.notAllowed',
  still_locked: 'streaming.unlock.stillLocked',
} as const satisfies Record<UnlockFailure, string>;

interface UnlockPanelProps {
  deviceId?: string;
  deviceName: string;
  snapshot: ViewerSnapshot;
  viewer: ViewerClient;
}

const UnlockPanel = ({ deviceId, deviceName, snapshot, viewer }: UnlockPanelProps) => {
  const { t } = useTranslation('device');
  const { failure, locked, submit, usingVault, vaultStale } = useScreenUnlock({
    deviceId,
    deviceName,
    snapshot,
    viewer,
  });
  const [password, setPassword] = useState('');
  const [remember, setRemember] = useState(true);

  if (!locked) return null;

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!password || snapshot.unlocking) return;
    if (await submit(password, remember)) setPassword('');
  };

  const notice = failure
    ? t(FAILURE_KEY[failure])
    : vaultStale
      ? t('streaming.unlock.vaultStale')
      : undefined;

  return (
    <Flexbox gap={10} {...stylex.props(styles.panel)}>
      <Flexbox horizontal align={'center'} gap={8}>
        <Icon icon={LockIcon} size={ICON_SIZE.sm} style={{ color: cssVar.colorTextSecondary }} />
        <Text weight={600}>{t('streaming.unlock.title', { name: deviceName })}</Text>
      </Flexbox>
      {usingVault ? (
        <Flexbox horizontal align={'center'} gap={8}>
          <Icon spin icon={Loader2Icon} size={ICON_SIZE.sm} />
          <Text type={'secondary'}>{t('streaming.unlock.usingVault')}</Text>
        </Flexbox>
      ) : (
        <form onSubmit={onSubmit}>
          <Flexbox gap={10}>
            <InputPassword
              autoFocus
              autoComplete={'off'}
              placeholder={t('streaming.unlock.placeholder', { name: deviceName })}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
            />
            <Flexbox horizontal align={'center'} justify={'space-between'}>
              {deviceId ? (
                <Checkbox checked={remember} onChange={(checked) => setRemember(Boolean(checked))}>
                  {t('streaming.unlock.remember')}
                </Checkbox>
              ) : (
                <span />
              )}
              <Button
                disabled={!password}
                htmlType={'submit'}
                loading={snapshot.unlocking}
                type={'primary'}
              >
                {t('streaming.unlock.submit')}
              </Button>
            </Flexbox>
          </Flexbox>
        </form>
      )}
      {notice && (
        <Text fontSize={12} role={'alert'} type={'danger'}>
          {notice}
        </Text>
      )}
    </Flexbox>
  );
};

export default UnlockPanel;
