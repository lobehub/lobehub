'use client';

import { useWatchBroadcast } from '@lobechat/electron-client-ipc';
import { Center, Empty } from '@lobehub/ui';
import { SkillsIcon } from '@lobehub/ui/icons';
import isEqual from 'fast-deep-equal';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router';

import AsyncError from '@/components/AsyncError';
import PublishedTime from '@/components/PublishedTime';
import DelayedFallback from '@/components/Skeleton/Delayed';
import SkillPageSkeleton from '@/components/Skeleton/SkillPage';
import {
  GitHubSkillSource,
  GitHubSkillUpdate,
  hasGitHubSource,
} from '@/features/AgentSkillDetail/GitHubSkillUpdate';
import { useElectronStore } from '@/store/electron';
import { skillSyncSelectors } from '@/store/electron/selectors';
import { useToolStore } from '@/store/tool';
import { isTrpcErrorCode } from '@/utils/trpcError';

import LibrarySkillBody from './LibrarySkillBody';
import LocalSkillBody from './LocalSkillBody';
import SkillPageFrame from './SkillPageFrame';
import { librarySkillView, skillVersionOptions } from './skillSyncView';
import SyncActions from './SyncActions';
import SyncNotice from './SyncNotice';
import { useSkillSync, useSkillSyncRun } from './useSkillSync';

/** A skill of the library (`/skills/library/:id`), and how this computer's copy relates to it. */
const LibrarySkillPageInner = ({ id }: { id: string }) => {
  const { t } = useTranslation(['setting', 'chat']);
  const { data, error, revalidate } = useToolStore((s) => s.useFetchAgentSkillDetail)(id);
  const { available, snapshot } = useSkillSync();
  const linked = useElectronStore(skillSyncSelectors.linkedEntry(id), isEqual);
  const problem = useElectronStore(skillSyncSelectors.problemOf(linked?.name), isEqual);
  const run = useSkillSyncRun(revalidate);
  const [picked, setPicked] = useState<string>();
  useWatchBroadcast('skillSyncUpdated', () => void revalidate());

  const skill = data?.skillDetail;
  // The local copy outlives a skill deleted elsewhere: the server's answer wins.
  if (isTrpcErrorCode(error, 'NOT_FOUND') || (data && !skill))
    return (
      <Center flex={1} height={'100%'}>
        <Empty
          description={t('agentOwnedSkill.detail.notFound', { ns: 'chat' })}
          icon={SkillsIcon}
        />
      </Center>
    );
  if (!skill)
    return error ? (
      <AsyncError error={error} variant={'page'} onRetry={() => void revalidate()} />
    ) : (
      <DelayedFallback>
        <SkillPageSkeleton />
      </DelayedFallback>
    );

  const entry = available ? linked : undefined;
  const view = librarySkillView(entry, { autoSync: !!snapshot?.autoSync, problem });
  const options = skillVersionOptions(entry);
  const version = options.find(({ key }) => key === picked) ?? options[0];
  const packageVersion = skill.manifest?.version;

  return (
    <SkillPageFrame
      title={skill.name}
      actions={
        <>
          {hasGitHubSource(skill) && (
            <>
              <GitHubSkillUpdate skill={skill} />
              <GitHubSkillSource skill={skill} />
            </>
          )}
          <SyncActions entry={entry} folder={version?.dir ?? entry?.dir} run={run} view={view} />
        </>
      }
      meta={
        <>
          {packageVersion && `v${packageVersion} · `}
          {t('agentSkillDetail.updatedAt')}{' '}
          <PublishedTime date={new Date(skill.updatedAt).toISOString()} />
        </>
      }
      notice={
        entry && (
          <SyncNotice
            entry={entry}
            options={options}
            run={run}
            version={version}
            view={view}
            onVersionChange={setPicked}
          />
        )
      }
    >
      {version?.dir ? (
        <LocalSkillBody dir={version.dir} />
      ) : (
        <LibrarySkillBody resourceTree={data?.resourceTree} skill={skill} />
      )}
    </SkillPageFrame>
  );
};

/** Keyed by skill, so the next one does not open on the last one's version. */
const LibrarySkillPage = () => {
  const { id } = useParams<{ id: string }>();
  return id ? <LibrarySkillPageInner id={id} key={id} /> : null;
};

LibrarySkillPage.displayName = 'LibrarySkillPage';

export default LibrarySkillPage;
