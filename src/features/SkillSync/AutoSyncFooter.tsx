'use client';

import { ActionIcon, cssVar, Flexbox, Icon, Switch, Text, toast } from '@lobehub/ui';
import { cssVar as sxVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import dayjs from 'dayjs';
import { LaptopIcon, RotateCwIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { ICON_SIZE } from '@/const/iconSize';
import { useElectronStore } from '@/store/electron';

import { useSkillSync } from './useSkillSync';

const styles = stylex.create({
  root: {
    borderBlockStartColor: sxVar.colorBorderSecondary,
    borderBlockStartStyle: 'solid',
    borderBlockStartWidth: 1,
    flex: 'none',
    paddingBlock: 12,
    paddingInline: 16,
  },
});

/** The switch that keeps this computer's skill folders and the library in step. */
const AutoSyncFooter = () => {
  const { t } = useTranslation(['setting', 'common']);
  const { available, error, isValidating, refresh, snapshot } = useSkillSync();
  const setSkillAutoSync = useElectronStore((s) => s.setSkillAutoSync);
  if (!available) return null;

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
  const status = () => {
    if (failure) return t('skillSync.auto.failed', { reason: failure });
    if (!snapshot) return t('skillSync.auto.checking');
    if (!snapshot.autoSync) return t('skillSync.auto.off');
    return snapshot.lastSyncedAt
      ? t('skillSync.auto.on', { time: dayjs(snapshot.lastSyncedAt).fromNow() })
      : t('skillSync.auto.syncing');
  };

  return (
    <Flexbox gap={4} {...stylex.props(styles.root)}>
      <Flexbox horizontal align={'center'} gap={8}>
        <Icon color={cssVar.colorTextSecondary} icon={LaptopIcon} size={ICON_SIZE.sm} />
        <Text ellipsis style={{ flex: 1, minWidth: 0 }} weight={500}>
          {t('skillSync.auto.title')}
        </Text>
        <Switch
          aria-label={t('skillSync.auto.title')}
          checked={!!snapshot?.autoSync}
          disabled={!snapshot}
          size={'small'}
          onChange={(checked) => void toggle(checked)}
        />
      </Flexbox>
      <Flexbox horizontal align={'center'} gap={4}>
        <Text
          ellipsis={failure ? { rows: 2, tooltip: failure } : undefined}
          fontSize={12}
          style={{ color: failure ? cssVar.colorWarningText : cssVar.colorTextSecondary, flex: 1 }}
        >
          {status()}
        </Text>
        {!!failure && (
          <ActionIcon
            icon={RotateCwIcon}
            loading={isValidating}
            size={'small'}
            title={t('retry', { ns: 'common' })}
            onClick={() => void refresh()}
          />
        )}
      </Flexbox>
    </Flexbox>
  );
};

AutoSyncFooter.displayName = 'SkillAutoSyncFooter';

export default AutoSyncFooter;
