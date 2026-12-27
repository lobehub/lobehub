'use client';

import { useWatchBroadcast } from '@lobechat/electron-client-ipc';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import AsyncError from '@/components/AsyncError';
import DelayedFallback from '@/components/Skeleton/Delayed';
import { SkillContentSkeleton } from '@/components/Skeleton/SkillPage';
import { useElectronStore } from '@/store/electron';
import { skillSyncSelectors } from '@/store/electron/selectors';
import { useToolStore } from '@/store/tool';

import { flattenSkillFiles, librarySkillMarkdown } from './librarySkillContent';
import SkillFiles from './SkillFiles';

const Pending = ({ error, onRetry }: { error?: unknown; onRetry: () => unknown }) =>
  error ? (
    <AsyncError error={error} variant={'block'} onRetry={() => void onRetry()} />
  ) : (
    <DelayedFallback>
      <SkillContentSkeleton />
    </DelayedFallback>
  );

/** What the library has. */
export const LibrarySkillBody = ({ id }: { id: string }) => {
  const { t } = useTranslation('setting');
  const { data, error, revalidate } = useToolStore((s) => s.useFetchAgentSkillDetail)(id);
  useWatchBroadcast('skillFilesUpdated', () => void revalidate());
  const files = useMemo(
    () => flattenSkillFiles(data?.resourceTree, t('skillSync.noPreview')),
    [data?.resourceTree, t],
  );

  if (!data?.skillDetail) return <Pending error={error} onRetry={revalidate} />;
  return <SkillFiles content={librarySkillMarkdown(data.skillDetail)} files={files} />;
};

LibrarySkillBody.displayName = 'LibrarySkillBody';

/** What is in a folder on this computer. */
export const LocalSkillBody = ({ dir }: { dir: string }) => {
  const { t } = useTranslation('setting');
  const { error, revalidate } = useElectronStore((s) => s.useFetchLocalSkill)(dir);
  const content = useElectronStore(skillSyncSelectors.localContent(dir));
  useWatchBroadcast('skillFilesUpdated', () => void revalidate());
  const files = useMemo(
    () =>
      content?.files.map((file) => ({
        content: file.content ?? t('skillSync.noPreview'),
        path: file.path,
      })),
    [content, t],
  );

  if (!content) return <Pending error={error} onRetry={revalidate} />;
  return <SkillFiles content={content.skillMd} files={files} />;
};

LocalSkillBody.displayName = 'LocalSkillBody';
