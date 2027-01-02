'use client';

import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { AddActivityMemoryParams } from '../../types';
import { getActivityMemoryViewModel } from './activityMemoryViewModel';
import { MemorySections } from './MemorySections';
import { useMemoryStatus } from './useMemoryStatus';

export interface ActivityMemoryCardProps {
  data?: AddActivityMemoryParams;
  loading?: boolean;
}

export const ActivityMemoryCard = memo<ActivityMemoryCardProps>(({ data, loading }) => {
  const { t } = useTranslation('plugin');
  const {
    details,
    entities,
    feedback,
    isEmpty,
    narrative,
    notes,
    schedule,
    status,
    summary,
    tags,
    timezone,
  } = getActivityMemoryViewModel(data);
  const statusText = useMemoryStatus(status);

  if (isEmpty) return null;

  return (
    <MemorySections
      entities={entities}
      loading={loading}
      tags={tags}
      fields={[
        {
          // When it happened is the anchor an episodic memory is recalled by.
          label: t('builtins.builtin-user-memory.field.time'),
          value: [schedule, schedule && timezone].filter(Boolean).join(' · '),
        },
        { label: t('builtins.builtin-user-memory.field.status'), value: statusText },
      ]}
      texts={[
        { label: t('builtins.builtin-user-memory.field.narrative'), value: narrative },
        { label: t('builtins.builtin-user-memory.field.summary'), value: summary },
        { label: t('builtins.builtin-user-memory.field.details'), value: details },
        { label: t('builtins.builtin-user-memory.field.notes'), value: notes },
        { label: t('builtins.builtin-user-memory.field.feedback'), value: feedback },
      ]}
    />
  );
});

ActivityMemoryCard.displayName = 'ActivityMemoryCard';

export default ActivityMemoryCard;
