import { createContext, useContext } from 'react';

import { useGlobalStore } from '@/store/global';
import { systemStatusSelectors } from '@/store/global/selectors';

/**
 * Whether the chat overview card opens before the user has chosen. The agent
 * chat opens it; a page can turn that off (the standalone `/topic/:id` page,
 * where Home already gives the conversation its context). An explicit toggle
 * (`status.showWorkingOverview`) always wins.
 */
export const WorkingOverviewDefaultOpenContext = createContext(true);

export const useShowWorkingOverview = (): boolean => {
  const defaultOpen = useContext(WorkingOverviewDefaultOpenContext);

  return useGlobalStore((s) =>
    defaultOpen
      ? systemStatusSelectors.showWorkingOverview(s)
      : (s.status.showWorkingOverview ?? false),
  );
};
