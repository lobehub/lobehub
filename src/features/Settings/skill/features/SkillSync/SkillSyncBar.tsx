'use client';

import type { SkillSyncSnapshot } from '@lobechat/electron-client-ipc';
import { Button, cssVar, Flexbox, Icon, Switch, Text, toast } from '@lobehub/ui';
import { cssVar as sxVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import dayjs from 'dayjs';
import { LaptopIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { ICON_SIZE } from '@/const/iconSize';
import { useElectronStore } from '@/store/electron';

const styles = stylex.create({
  // Same 12px inset as the page header and the rows, so the left edges agree.
  root: {
    backgroundColor: sxVar.colorFillQuaternary,
    borderRadius: sxVar.borderRadiusLG,
    marginBlockStart: 16,
    marginInline: 12,
    paddingBlock: 12,
    paddingInline: 16,
  },
});

interface SkillSyncBarProps {
  error?: unknown;
  onRetry: () => void;
  retrying: boolean;
  snapshot?: SkillSyncSnapshot;
}

/** The switch that keeps this computer's skill folders and the library in step. */
const SkillSyncBar = ({ error, onRetry, retrying, snapshot }: SkillSyncBarProps) => {
  const { t } = useTranslation(['setting', 'common']);
  const setSkillAutoSync = useElectronStore((s) => s.setSkillAutoSync);

  const toggle = async (enabled: boolean) => {
    try {
      await setSkillAutoSync(enabled);
    } catch (cause) {
      toast.error({
        description: cause instanceof Error ? cause.message : undefined,
        title: t('skillSync.toast.failed'),
      });
    }
  };

  const failure =
    (error instanceof Error ? error.message : undefined) ??
    (snapshot?.autoSync ? snapshot.lastError : undefined);
  const description = () => {
    if (failure) return t('skillSync.bar.failed', { reason: failure });
    if (!snapshot) return t('skillSync.bar.checking');
    if (!snapshot.autoSync) return t('skillSync.bar.off');
    return snapshot.lastSyncedAt
      ? t('skillSync.bar.on', { time: dayjs(snapshot.lastSyncedAt).fromNow() })
      : t('skillSync.bar.syncing');
  };

  return (
    <Flexbox horizontal align={'center'} gap={12} {...stylex.props(styles.root)}>
      <Icon color={cssVar.colorTextSecondary} icon={LaptopIcon} size={ICON_SIZE.lg} />
      <Flexbox flex={1} gap={2} style={{ minWidth: 0 }}>
        <Text weight={500}>{t('skillSync.bar.title')}</Text>
        <Text color={failure ? cssVar.colorWarningText : cssVar.colorTextSecondary} fontSize={12}>
          {description()}
        </Text>
      </Flexbox>
      {!!failure && (
        <Button loading={retrying} size={'small'} onClick={onRetry}>
          {t('retry', { ns: 'common' })}
        </Button>
      )}
      <Switch
        aria-label={t('skillSync.bar.title')}
        checked={!!snapshot?.autoSync}
        disabled={!snapshot}
        onChange={(checked) => void toggle(checked)}
      />
    </Flexbox>
  );
};

SkillSyncBar.displayName = 'SkillSyncBar';

export default SkillSyncBar;
