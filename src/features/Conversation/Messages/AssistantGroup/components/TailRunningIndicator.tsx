import type { ComponentProps } from 'react';
import { memo } from 'react';

import ContentLoading from '@/features/Conversation/Messages/components/ContentLoading';

import { useHasFollowUpBelow } from './useTurnFollowUp';

interface TailRunningIndicatorProps extends ComponentProps<typeof ContentLoading> {
  isLatestItem?: boolean;
  /** Id of the row the turn is shown in. */
  rowId: string;
}

/**
 * The "still running" line at the end of a turn. Left out once a follow-up sits
 * below it: the line goes away when the next step starts, and would pull the
 * follow-up up with it.
 */
const TailRunningIndicator = memo<TailRunningIndicatorProps>(({ isLatestItem, rowId, ...props }) =>
  useHasFollowUpBelow(rowId, isLatestItem) ? null : <ContentLoading {...props} />,
);

TailRunningIndicator.displayName = 'TailRunningIndicator';

export default TailRunningIndicator;
