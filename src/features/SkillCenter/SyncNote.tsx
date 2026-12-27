'use client';

import { Button, cssVar, Flexbox, Icon, Segmented, Text } from '@lobehub/ui';
import { InfoIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { ICON_SIZE } from '@/const/iconSize';

import { CLOUD_VERSION, skillRootLabel, type SkillVersionOption } from '../SkillSync/skillSyncView';
import { useNoteText } from '../SkillSync/useNoteText';
import type { SkillSyncRun } from '../SkillSync/useSkillSync';
import NoteBox from './NoteBox';
import type { SkillCardData } from './skillCards';

interface SyncNoteProps {
  card: SkillCardData;
  onVersionChange: (key: string) => void;
  options: SkillVersionOption[];
  run: SkillSyncRun;
  /** The version whose content is below. */
  version?: SkillVersionOption;
}

/**
 * Why a skill is not in step, right above its content. A choice between versions is made
 * while reading them: the one button keeps the version on screen.
 */
const SyncNote = ({ card, onVersionChange, options, run, version }: SyncNoteProps) => {
  const { t } = useTranslation('setting');
  const { entry, view } = card;
  const text = useNoteText(view.note);
  if (!entry || !view.note) return null;

  const { dir, duplicateCredentialFiles, id, linkTarget, state } = entry;
  const credentialFiles =
    (version?.dir && duplicateCredentialFiles?.[version.dir]) || entry.credentialFiles || [];
  // Uploading keys needs a yes of its own, whatever the choice was about.
  const hasKeys = credentialFiles.length > 0;
  const keysDesc =
    hasKeys &&
    `${t('skillSync.note.credentials', { file: credentialFiles[0] })} ${t('skillSync.credentials.desc')}`;

  const decision = (): { desc?: string; keep?: () => void; label?: string } => {
    if (view.action === 'openFolder' && dir)
      return { keep: () => run.openFolder(dir), label: t('skillSync.action.openFolder') };
    if (view.action === 'confirmKeys')
      return {
        desc: t('skillSync.credentials.desc'),
        keep: dir ? () => run.upload({ allowSecrets: true, dirs: [dir] }) : undefined,
        label: t('skillSync.credentials.upload'),
      };
    if (view.action !== 'choose' || !version) return {};
    if (state === 'duplicate')
      return {
        desc: keysDesc || t('skillSync.duplicate.desc'),
        keep: version.dir
          ? () => run.upload({ allowSecrets: hasKeys, dirs: [version.dir!], force: !!id })
          : undefined,
        label: t(hasKeys ? 'skillSync.credentials.upload' : 'skillSync.duplicate.use'),
      };
    if (!version.dir)
      return linkTarget
        ? { desc: t('skillSync.conflict.linked') }
        : {
            desc: t('skillSync.conflict.keepCloud'),
            keep: id ? () => run.download({ force: true, ids: [id] }) : undefined,
            label: t('skillSync.conflict.cloud'),
          };
    return {
      desc: keysDesc || t('skillSync.conflict.keepLocal'),
      keep: () => run.upload({ allowSecrets: hasKeys, dirs: [version.dir!], force: true }),
      label: t(hasKeys ? 'skillSync.credentials.upload' : 'skillSync.conflict.local'),
    };
  };
  const { desc, keep, label } = decision();

  return (
    <NoteBox>
      <Flexbox horizontal align={'flex-start'} gap={8}>
        <Icon
          color={cssVar.colorTextSecondary}
          icon={InfoIcon}
          size={ICON_SIZE.sm}
          style={{ flex: 'none', marginBlockStart: 4 }}
        />
        <Text fontSize={13} style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
          {text}
        </Text>
      </Flexbox>
      {view.action === 'confirmKeys' && credentialFiles.length > 1 && (
        <Text code fontSize={12}>
          {credentialFiles.join('  ')}
        </Text>
      )}
      {options.length > 0 && version && (
        <Segmented
          size={'small'}
          style={{ alignSelf: 'flex-start' }}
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
      {(desc || keep) && (
        <Flexbox horizontal align={'center'} gap={12} justify={'space-between'}>
          <Text fontSize={12} style={{ minWidth: 0 }} type={'secondary'}>
            {desc}
          </Text>
          {keep && (
            <Button
              loading={run.running}
              size={'small'}
              style={{ flex: 'none' }}
              variant={'secondary'}
              onClick={keep}
            >
              {label}
            </Button>
          )}
        </Flexbox>
      )}
    </NoteBox>
  );
};

SyncNote.displayName = 'SkillSyncNote';

export default SyncNote;
