'use client';

import { Center, Empty } from '@lobehub/ui';
import { SkillsIcon } from '@lobehub/ui/icons';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Navigate, useParams } from 'react-router';

import AsyncError from '@/components/AsyncError';
import DelayedFallback from '@/components/Skeleton/Delayed';
import SkillPageSkeleton from '@/components/Skeleton/SkillPage';
import { useElectronStore } from '@/store/electron';
import { desktopStateSelectors } from '@/store/electron/selectors';

import LocalSkillBody from './LocalSkillBody';
import SkillPageFrame from './SkillPageFrame';
import {
  findLocalSkill,
  localSkillView,
  SKILL_SYNC_PATH,
  skillEntryPath,
  skillVersionOptions,
} from './skillSyncView';
import SyncActions from './SyncActions';
import SyncNotice from './SyncNotice';
import { useSkillSync, useSkillSyncRun } from './useSkillSync';

/** A skill folder the library does not have (`/skills/local/:source/:name`). */
const LocalSkillPageInner = ({ name, source }: { name?: string; source?: string }) => {
  const { t } = useTranslation('setting');
  const { available, error, refresh, snapshot } = useSkillSync();
  const run = useSkillSyncRun();
  const [picked, setPicked] = useState<string>();
  const found = findLocalSkill(snapshot?.entries ?? [], { name, source });
  const options = skillVersionOptions(found?.entry);
  const version = options.find(({ key }) => key === (picked ?? found?.dir)) ?? options[0];
  const dir = version?.dir ?? found?.dir;
  const path = useElectronStore(desktopStateSelectors.displayRelativePath(dir ?? ''));

  if (!found || !dir) {
    if (available && !snapshot)
      return error ? (
        <AsyncError error={error} variant={'page'} onRetry={() => void refresh()} />
      ) : (
        <DelayedFallback>
          <SkillPageSkeleton />
        </DelayedFallback>
      );
    return (
      <Center flex={1} height={'100%'}>
        <Empty description={t('skillSync.notFound.local')} icon={SkillsIcon} />
      </Center>
    );
  }

  // Uploaded, by this page or by "sync all": it lives in the library from now on. Of folders
  // sharing a name, the one kept may not be the one the address names.
  const kept = picked && snapshot?.entries.find((item) => item.dir === picked);
  const uploaded = kept || found.entry;
  if (uploaded.id && !uploaded.shadows)
    return (
      <>
        <Navigate replace to={skillEntryPath(uploaded)!} />
        <SkillPageSkeleton />
      </>
    );

  const { entry } = found;

  const view = localSkillView(entry);
  return (
    <SkillPageFrame
      actions={<SyncActions entry={entry} folder={dir} run={run} view={view} />}
      back={{ label: t('skillSync.page.back'), to: SKILL_SYNC_PATH }}
      meta={path}
      title={entry.name}
      notice={
        <SyncNotice
          entry={entry}
          options={options}
          run={run}
          version={version}
          view={view}
          onVersionChange={setPicked}
        />
      }
    >
      <LocalSkillBody dir={dir} />
    </SkillPageFrame>
  );
};

/** Keyed by address, so the next skill does not open on the last one's version. */
const LocalSkillPage = () => {
  const { name, source } = useParams<{ name: string; source: string }>();
  return <LocalSkillPageInner key={`${source}/${name}`} name={name} source={source} />;
};

LocalSkillPage.displayName = 'LocalSkillPage';

export default LocalSkillPage;
