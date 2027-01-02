'use client';

import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { IdentityMemoryViewModel } from './identityMemoryViewModel';
import { MemorySections } from './MemorySections';

export interface IdentityMemoryCardProps {
  data: IdentityMemoryViewModel;
  loading?: boolean;
  /** The title row does not name the memory, so say what it is now called. */
  showTitle?: boolean;
}

/**
 * One identity fact. Shared by add and update: an update only sends the fields it
 * writes, so what is shown is what changed.
 */
export const IdentityMemoryCard = memo<IdentityMemoryCardProps>(({ data, loading, showTitle }) => {
  const { t } = useTranslation('plugin');
  const {
    confidence,
    description,
    details,
    episodicDate,
    isEmpty,
    labels,
    relationship,
    role,
    sourceEvidence,
    summary,
    tags,
    title,
  } = data;

  if (isEmpty) return null;

  return (
    <MemorySections
      loading={loading}
      tags={[...new Set([...labels, ...tags])]}
      fields={[
        { label: t('builtins.builtin-user-memory.field.title'), value: showTitle && title },
        { label: t('builtins.builtin-user-memory.field.role'), value: role },
        { label: t('builtins.builtin-user-memory.field.relationship'), value: relationship },
        { label: t('builtins.builtin-user-memory.field.time'), value: episodicDate },
        {
          label: t('builtins.builtin-user-memory.field.confidence'),
          value: confidence !== undefined && `${confidence}%`,
        },
      ]}
      texts={[
        { label: t('builtins.builtin-user-memory.field.description'), value: description },
        { label: t('builtins.builtin-user-memory.field.summary'), value: summary },
        { label: t('builtins.builtin-user-memory.field.details'), value: details },
        { label: t('builtins.builtin-user-memory.field.evidence'), value: sourceEvidence },
      ]}
    />
  );
});

IdentityMemoryCard.displayName = 'IdentityMemoryCard';

export default IdentityMemoryCard;
