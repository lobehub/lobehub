'use client';

import { useWatchBroadcast } from '@lobechat/electron-client-ipc';
import { Center } from '@lobehub/ui';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import AsyncError from '@/components/AsyncError';
import DelayedFallback from '@/components/Skeleton/Delayed';
import { SkillTabsSkeleton } from '@/components/Skeleton/SkillPage';
import SkillTabs from '@/features/SkillViewer/SkillTabs';
import { useElectronStore } from '@/store/electron';
import { skillSyncSelectors } from '@/store/electron/selectors';
import { useToolStore } from '@/store/tool';

import { flattenSkillFiles, librarySkillMarkdown } from './librarySkillContent';

const Pending = ({ error, onRetry }: { error?: unknown; onRetry: () => unknown }) =>
  error ? (
    <Center flex={1} paddingBlock={24}>
      <AsyncError error={error} variant={'block'} onRetry={() => void onRetry()} />
    </Center>
  ) : (
    <DelayedFallback>
      <SkillTabsSkeleton />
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

  const skill = data?.skillDetail;

  if (!skill) return <Pending error={error} onRetry={revalidate} />;
  return (
    <SkillTabs
      content={librarySkillMarkdown(skill)}
      entityId={`library-skill:${skill.id}:${new Date(skill.updatedAt).getTime()}`}
      files={files}
      latestVersion={skill.latestVersion}
      versions={data?.versions}
    />
  );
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
  return (
    <SkillTabs
      content={content.skillMd}
      // A folder has no revision: what it says tells a saved edit apart.
      entityId={`local-skill:${dir}:${content.skillMd}`}
      files={files}
    />
  );
};

LocalSkillBody.displayName = 'LocalSkillBody';
