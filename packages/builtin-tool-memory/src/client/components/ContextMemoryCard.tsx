'use client';

import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { AddContextMemoryParams } from '../../types';
import { getContextMemoryViewModel } from './contextMemoryViewModel';
import { MemorySections } from './MemorySections';
import { useMemoryStatus } from './useMemoryStatus';

export interface ContextMemoryCardProps {
  data?: AddContextMemoryParams;
  loading?: boolean;
}

export const ContextMemoryCard = memo<ContextMemoryCardProps>(({ data, loading }) => {
  const { t } = useTranslation('plugin');
  const {
    description,
    details,
    entities,
    impact,
    isEmpty,
    labels,
    status,
    summary,
    tags,
    urgency,
  } = getContextMemoryViewModel(data);
  const statusText = useMemoryStatus(status);

  if (isEmpty) return null;

  return (
    <MemorySections
      entities={entities}
      loading={loading}
      tags={[...new Set([...labels, ...tags])]}
      fields={[
        { label: t('builtins.builtin-user-memory.field.status'), value: statusText },
        {
          label: t('builtins.builtin-user-memory.field.impact'),
          value: impact !== undefined && `${impact}%`,
        },
        {
          label: t('builtins.builtin-user-memory.field.urgency'),
          value: urgency !== undefined && `${urgency}%`,
        },
      ]}
      texts={[
        { label: t('builtins.builtin-user-memory.field.description'), value: description },
        { label: t('builtins.builtin-user-memory.field.summary'), value: summary },
        { label: t('builtins.builtin-user-memory.field.details'), value: details },
      ]}
    />
  );
});

ContextMemoryCard.displayName = 'ContextMemoryCard';

export default ContextMemoryCard;
