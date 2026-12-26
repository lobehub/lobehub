'use client';

import { useWatchBroadcast } from '@lobechat/electron-client-ipc';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import AsyncError from '@/components/AsyncError';
import DelayedFallback from '@/components/Skeleton/Delayed';
import { SkillContentSkeleton } from '@/components/Skeleton/SkillPage';
import SkillViewer from '@/features/SkillViewer';
import { useElectronStore } from '@/store/electron';
import { skillSyncSelectors } from '@/store/electron/selectors';

/** A skill folder on this computer, read-only. */
const LocalSkillBody = ({ dir }: { dir: string }) => {
  const { t } = useTranslation('setting');
  const { error, revalidate } = useElectronStore((s) => s.useFetchLocalSkill)(dir);
  const content = useElectronStore(skillSyncSelectors.localContent(dir));
  useWatchBroadcast('skillSyncUpdated', () => void revalidate());

  const files = useMemo(
    () =>
      content?.files.map((file) => ({
        content: file.content ?? t('skillSync.noPreview'),
        path: file.path,
      })),
    [content, t],
  );

  if (!content)
    return error ? (
      <AsyncError error={error} variant={'page'} onRetry={() => void revalidate()} />
    ) : (
      <DelayedFallback>
        <SkillContentSkeleton />
      </DelayedFallback>
    );

  return (
    <SkillViewer
      content={content.skillMd}
      entityId={`local-skill:${dir}:${content.revision}`}
      files={files}
      filesPosition={'start'}
      key={dir}
    />
  );
};

LocalSkillBody.displayName = 'LocalSkillBody';

export default LocalSkillBody;
