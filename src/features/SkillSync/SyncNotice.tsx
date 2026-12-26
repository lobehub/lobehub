'use client';

import type { SkillSyncEntry } from '@lobechat/electron-client-ipc';
import { Button, cssVar, Flexbox, Icon, Segmented, Text } from '@lobehub/ui';
import { cssVar as sxVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { InfoIcon, TriangleAlertIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { ICON_SIZE } from '@/const/iconSize';
import { useElectronStore } from '@/store/electron';
import { desktopStateSelectors } from '@/store/electron/selectors';

import {
  CLOUD_VERSION,
  skillRootLabel,
  type SkillSyncView,
  type SkillVersionOption,
} from './skillSyncView';
import type { SkillSyncRun } from './useSkillSync';

const styles = stylex.create({
  info: {
    backgroundColor: sxVar.colorFillQuaternary,
  },
  root: {
    borderBlockEndColor: sxVar.colorBorderSecondary,
    borderBlockEndStyle: 'solid',
    borderBlockEndWidth: 1,
    flex: 'none',
    paddingBlock: 12,
    paddingInline: 16,
  },
  warning: {
    backgroundColor: sxVar.colorWarningBg,
  },
});

interface SyncNoticeProps {
  entry: SkillSyncEntry;
  onVersionChange: (key: string) => void;
  options: SkillVersionOption[];
  run: SkillSyncRun;
  /** The version whose content is on screen. */
  version?: SkillVersionOption;
  view: SkillSyncView;
}

/**
 * Why a skill is not in step, right above its content. A choice between versions is made
 * while reading them: the one button keeps the version on screen.
 */
const SyncNotice = ({ entry, onVersionChange, options, run, version, view }: SyncNoticeProps) => {
  const { t } = useTranslation('setting');
  const { note, warning } = view;
  const path = useElectronStore(
    desktopStateSelectors.displayRelativePath(note && 'path' in note ? note.path : ''),
  );
  if (!note) return null;

  const { credentialFiles = [], dir, id, linkTarget, state } = entry;

  const decision = (): { desc?: string; keep?: () => void; label?: string } => {
    if (view.action === 'confirmKeys')
      return {
        desc: t('skillSync.credentials.desc'),
        keep: dir ? () => run.upload({ allowSecrets: true, dirs: [dir] }) : undefined,
        label: t('skillSync.credentials.upload'),
      };
    if (view.action !== 'choose' || !version) return {};
    if (state === 'duplicate')
      return {
        desc: t('skillSync.duplicate.desc'),
        keep: version.dir ? () => run.upload({ dirs: [version.dir!], force: !!id }) : undefined,
        label: t('skillSync.duplicate.use'),
      };
    if (!version.dir)
      return linkTarget
        ? { desc: t('skillSync.conflict.linked') }
        : {
            desc: t('skillSync.conflict.keepCloud'),
            keep: id ? () => run.download({ force: true, ids: [id] }) : undefined,
            label: t('skillSync.conflict.cloud'),
          };
    // Keeping this computer's version uploads it, keys included: say so first.
    const hasKeys = credentialFiles.length > 0;
    return {
      desc: hasKeys
        ? `${t('skillSync.note.credentials', { file: credentialFiles[0] })} ${t('skillSync.credentials.desc')}`
        : t('skillSync.conflict.keepLocal'),
      keep: () => run.upload({ allowSecrets: hasKeys, dirs: [version.dir!], force: true }),
      label: t(hasKeys ? 'skillSync.credentials.upload' : 'skillSync.conflict.local'),
    };
  };
  const { desc, keep, label } = decision();

  return (
    <Flexbox
      gap={12}
      role={'status'}
      {...stylex.props(styles.root, warning ? styles.warning : styles.info)}
    >
      <Flexbox horizontal align={'center'} gap={12} wrap={'wrap'}>
        <Flexbox horizontal align={'flex-start'} flex={1} gap={8} style={{ minWidth: 240 }}>
          <Icon
            color={warning ? cssVar.colorWarning : cssVar.colorTextSecondary}
            icon={warning ? TriangleAlertIcon : InfoIcon}
            size={ICON_SIZE.sm}
            style={{ flex: 'none', marginBlockStart: 3 }}
          />
          <Flexbox gap={2} style={{ minWidth: 0 }}>
            <Text>{t(`skillSync.note.${note.key}`, { ...note, path })}</Text>
            {desc && (
              <Text fontSize={12} type={'secondary'}>
                {desc}
              </Text>
            )}
            {view.action === 'confirmKeys' && credentialFiles.length > 1 && (
              <Text code fontSize={12}>
                {credentialFiles.join('  ')}
              </Text>
            )}
          </Flexbox>
        </Flexbox>
        {view.action === 'openFolder' && dir && (
          <Button size={'small'} onClick={() => run.openFolder(dir)}>
            {t('skillSync.action.openFolder')}
          </Button>
        )}
        {keep && (
          <Button loading={run.running} size={'small'} onClick={keep}>
            {label}
          </Button>
        )}
      </Flexbox>
      {options.length > 0 && version && (
        <Segmented
          style={{ alignSelf: 'flex-start', marginInlineStart: 24 }}
          value={version.key}
          options={options.map((option) => ({
            label:
              option.key === CLOUD_VERSION
                ? t('skillSync.version.cloud')
                : state === 'duplicate'
                  ? skillRootLabel(option.dir!)
                  : t('skillSync.version.local'),
            value: option.key,
          }))}
          onChange={(key) => onVersionChange(String(key))}
        />
      )}
    </Flexbox>
  );
};

SyncNotice.displayName = 'SkillSyncNotice';

export default SyncNotice;
