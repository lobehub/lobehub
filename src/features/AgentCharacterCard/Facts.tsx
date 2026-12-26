'use client';

import type { AgentProfile } from '@lobechat/types';
import { AGENT_GENDERS, MBTI_TYPES, ZODIAC_SIGNS } from '@lobechat/types';
import { DropdownMenu } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { Fragment, memo } from 'react';
import { useTranslation } from 'react-i18next';

import { paper } from './paper.stylex';

const styles = stylex.create({
  empty: { color: paper.faint },
  fact: {
    font: 'inherit',
    color: 'inherit',
    cursor: 'pointer',
    appearance: 'none',
    margin: 0,
    padding: 0,
    borderWidth: 0,
    borderStyle: 'none',
    borderColor: 'currentcolor',
    borderRadius: '4px',
    backgroundColor: 'transparent',
    textDecorationLine: { 'default': 'none', ':hover': 'underline', ':focus-visible': 'underline' },
    textUnderlineOffset: '4px',
  },
});

interface FactsProps {
  onSave: (patch: Partial<AgentProfile>) => Promise<void>;
  profile?: AgentProfile;
  readOnly?: boolean;
}

/** `ENTP · Gemini · Female`, each part changed by clicking it. */
export const Facts = memo<FactsProps>(({ onSave, profile, readOnly }) => {
  const { t } = useTranslation('setting');

  const facts = [
    {
      key: 'mbti' as const,
      name: t('characterCard.mbti'),
      options: MBTI_TYPES.map((value) => ({ label: value as string, value: value as string })),
    },
    {
      key: 'zodiac' as const,
      name: t('characterCard.zodiac.label'),
      options: ZODIAC_SIGNS.map((value) => ({
        label: t(`characterCard.zodiac.${value}`),
        value: value as string,
      })),
    },
    {
      key: 'gender' as const,
      name: t('characterCard.gender.label'),
      options: AGENT_GENDERS.map((value) => ({
        label: t(`characterCard.gender.${value}`),
        value: value as string,
      })),
    },
  ].map((fact) => ({
    ...fact,
    label: fact.options.find(({ value }) => value === profile?.[fact.key])?.label,
  }));

  if (readOnly) return <div>{facts.flatMap(({ label }) => label ?? []).join(' · ')}</div>;

  // A failed save is reported by the store, which also puts the old value back.
  const pick = (key: 'gender' | 'mbti' | 'zodiac', value?: string) =>
    void onSave({ [key]: value } as Partial<AgentProfile>).catch(() => {});

  return (
    <div>
      {facts.map(({ key, label, name, options }, index) => (
        <Fragment key={key}>
          {index > 0 ? ' · ' : null}
          <DropdownMenu
            items={[
              ...options.map((option) => ({
                checked: option.value === profile?.[key],
                key: option.value,
                label: option.label,
                onCheckedChange: () => pick(key, option.value),
                type: 'checkbox' as const,
              })),
              { type: 'divider' as const },
              {
                disabled: !label,
                key: 'clear',
                label: t('characterCard.clear'),
                onClick: () => pick(key),
              },
            ]}
          >
            <button
              aria-label={label ? `${name}: ${label}` : name}
              type={'button'}
              {...stylex.props(styles.fact, !label && styles.empty)}
            >
              {label ?? name}
            </button>
          </DropdownMenu>
        </Fragment>
      ))}
    </div>
  );
});

Facts.displayName = 'CharacterCardFacts';
