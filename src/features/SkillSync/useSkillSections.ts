import { useMemo } from 'react';

import { useToolStore } from '@/store/tool';

import { matchesKeyword } from './skillSyncView';

/** The library's skills, listed beside the agents' own. */
export const useSkillSections = (keyword = '') => {
  const { data, error, isLoading } = useToolStore((s) => s.useFetchAgentSkills)(true);

  const library = useMemo(
    // By name, like the other lists: by date, a row would jump whenever it syncs.
    () =>
      (data ?? [])
        .filter(({ name }) => matchesKeyword(name, keyword))
        .sort((a, b) => a.name.localeCompare(b.name)),
    [data, keyword],
  );

  return { error, isLoading, library };
};
