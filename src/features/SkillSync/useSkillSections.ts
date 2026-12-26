import { useMemo } from 'react';

import { useToolStore } from '@/store/tool';

import { matchesKeyword } from './skillSyncView';
import { useSkillSync } from './useSkillSync';

/** The Skills page's lists beside the agents' own skills: the library, and this computer. */
export const useSkillSections = (keyword = '') => {
  const { data, error, isLoading } = useToolStore((s) => s.useFetchAgentSkills)(true);
  const sync = useSkillSync();
  const { available, localEntries } = sync;

  const library = useMemo(
    // By name, like the other lists: by date, a row would jump whenever it syncs.
    () =>
      (data ?? [])
        .filter(({ name }) => matchesKeyword(name, keyword))
        .sort((a, b) => a.name.localeCompare(b.name)),
    [data, keyword],
  );
  const local = useMemo(
    () => localEntries.filter(({ name }) => matchesKeyword(name, keyword)),
    [localEntries, keyword],
  );

  return {
    error,
    isLoading,
    library,
    local,
    /** The folders of this computer are still being compared for the first time. */
    localPending: available && !sync.snapshot && !sync.error,
    synced: available,
  };
};
