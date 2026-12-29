import { useCallback, useState } from 'react';

import type { BriefItem } from '@/features/DailyBrief/types';
import { useBriefStore } from '@/store/brief';

/** Opening a news brief reads it: there is nothing to decide. */
export const useNewsDisclosure = (brief: BriefItem) => {
  const markBriefRead = useBriefStore((s) => s.markBriefRead);
  const [expanded, setExpanded] = useState(false);
  // By id, not a flag: the row stays mounted when its task reports again, and
  // the new brief has not been read.
  const [localReadId, setLocalReadId] = useState<string>();
  // Derived, not snapshotted: the day digest keeps resolved briefs in the list,
  // and a bulk mark-all-read updates them through an SWR revalidation — a
  // useState seeded from the first render would never pick that up.
  const read = localReadId === brief.id || Boolean(brief.readAt) || Boolean(brief.resolvedAt);

  const toggle = useCallback(() => {
    if (!expanded && !read) {
      setLocalReadId(brief.id);
      void markBriefRead(brief.id);
    }
    setExpanded(!expanded);
  }, [brief.id, expanded, markBriefRead, read]);

  return { expanded, read, toggle };
};
