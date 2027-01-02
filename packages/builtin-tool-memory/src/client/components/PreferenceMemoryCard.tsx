'use client';

import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { AddPreferenceMemoryParams } from '../../types';
import { asText, asTextList } from './memoryArgs';
import { MemorySections } from './MemorySections';

export interface PreferenceMemoryCardProps {
  data?: AddPreferenceMemoryParams;
  loading?: boolean;
}

export const PreferenceMemoryCard = memo<PreferenceMemoryCardProps>(({ data, loading }) => {
  const { t } = useTranslation('plugin');
  const { details, summary, withPreference } = data || {};
  const { appContext, conclusionDirectives, originContext, suggestions } = withPreference || {};

  const tags = asTextList(data?.tags);
  const safeSuggestions = asTextList(suggestions);
  const texts = [
    // What to do from now on. The rest says where it comes from.
    {
      label: t('builtins.builtin-user-memory.field.directive'),
      value: asText(conclusionDirectives),
    },
    { label: t('builtins.builtin-user-memory.field.summary'), value: asText(summary) },
    { label: t('builtins.builtin-user-memory.field.details'), value: asText(details) },
    {
      label: t('builtins.builtin-user-memory.field.suggestions'),
      value: safeSuggestions.map((item) => `- ${item}`).join('\n'),
    },
  ];
  const fields = [
    { label: t('builtins.builtin-user-memory.field.actor'), value: asText(originContext?.actor) },
    {
      label: t('builtins.builtin-user-memory.field.scenario'),
      value: asText(originContext?.scenario),
    },
    {
      label: t('builtins.builtin-user-memory.field.trigger'),
      value: asText(originContext?.trigger),
    },
    {
      label: t('builtins.builtin-user-memory.field.applicableWhen'),
      value: asText(originContext?.applicableWhen),
    },
    {
      label: t('builtins.builtin-user-memory.field.notApplicableWhen'),
      value: asText(originContext?.notApplicableWhen),
    },
    {
      label: t('builtins.builtin-user-memory.field.app'),
      value: asTextList([appContext?.app, appContext?.feature, appContext?.surface]).join(' · '),
    },
  ];

  if (tags.length === 0 && ![...texts, ...fields].some(({ value }) => value)) return null;

  return <MemorySections fields={fields} loading={loading} tags={tags} texts={texts} />;
});

PreferenceMemoryCard.displayName = 'PreferenceMemoryCard';

export default PreferenceMemoryCard;
