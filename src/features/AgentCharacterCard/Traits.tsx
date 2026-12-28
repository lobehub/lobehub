'use client';

import type { AgentProfile } from '@lobechat/types';
import { AGENT_PERSONA_TRAIT_COUNT } from '@lobechat/types';
import * as stylex from '@stylexjs/stylex';
import { XIcon } from 'lucide-react';
import { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { addPersonaTraits, splitPersonaTraits } from '@/services/artworkGeneration/personaTraits';

import { paper } from './paper.stylex';

const styles = stylex.create({
  add: {
    display: 'inline-grid',
    minWidth: 0,
    borderRadius: '4px',
    outlineColor: { 'default': 'transparent', ':focus-within': paper.outlineFocus },
    outlineOffset: '2px',
    outlineStyle: 'solid',
    outlineWidth: '1px',
  },
  field: {
    'font': 'inherit',
    'color': 'inherit',
    'gridColumnStart': '1',
    'gridRowStart': '1',
    'appearance': 'none',
    'width': '100%',
    'minWidth': 0,
    'margin': 0,
    'padding': 0,
    'borderWidth': 0,
    'borderStyle': 'none',
    'borderColor': 'currentcolor',
    'outline': 'none',
    'backgroundColor': 'transparent',
    '::placeholder': { color: paper.faint },
  },
  // Same text in the same grid cell: it gives the field its width.
  mirror: {
    overflow: 'hidden',
    gridColumnStart: '1',
    gridRowStart: '1',
    visibility: 'hidden',
    whiteSpace: 'pre',
  },
  remove: {
    'position': 'relative',
    'display': 'inline-flex',
    'font': 'inherit',
    'color': 'inherit',
    'opacity': { 'default': 0.5, ':hover': 1, ':focus-visible': 1 },
    'cursor': 'pointer',
    'appearance': 'none',
    'margin': 0,
    'padding': '2px',
    'borderWidth': 0,
    'borderStyle': 'none',
    'borderColor': 'currentcolor',
    'borderRadius': '4px',
    'backgroundColor': 'transparent',
    // The mark is far smaller than a finger.
    '::after': {
      content: "''",
      position: 'absolute',
      insetBlock: '-10px',
      insetInline: '-8px',
      display: { 'default': 'none', '@media (pointer: coarse)': 'block' },
    },
  },
  root: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: '6px',
    alignItems: 'center',
    marginBlockStart: '4px',
    fontSize: '13px',
    lineHeight: '20px',
  },
  trait: {
    display: 'inline-flex',
    gap: '2px',
    alignItems: 'center',
    minWidth: 0,
    paddingBlock: '2px',
    paddingInline: '8px',
    borderRadius: '6px',
    color: paper.tag,
    backgroundColor: paper.tagFill,
    overflowWrap: 'anywhere',
  },
  traitEditable: { paddingInlineEnd: '4px' },
});

interface TraitsProps {
  onSave: (patch: Partial<AgentProfile>) => Promise<void>;
  profile?: AgentProfile;
  readOnly?: boolean;
}

/** Free labels for its character, added and removed where they stand. */
export const Traits = memo<TraitsProps>(({ onSave, profile, readOnly }) => {
  const { t } = useTranslation('setting');
  const [draft, setDraft] = useState('');
  const traits = profile?.personaTraits ?? [];

  if (readOnly && traits.length === 0) return null;

  const save = (next: string[]) => onSave({ personaTraits: next.length > 0 ? next : undefined });

  const add = async () => {
    if (!draft.trim()) return;
    const next = addPersonaTraits(traits, splitPersonaTraits(draft));
    setDraft('');
    if (next.length === traits.length) return;
    try {
      await save(next);
    } catch {
      // The store has reported it and put the old list back; the text returns to be sent again.
      setDraft((current) => current || draft);
    }
  };

  const placeholder = t(
    traits.length > 0 ? 'characterCard.traits.add' : 'characterCard.traits.placeholder',
  );

  return (
    <div {...stylex.props(styles.root)}>
      {traits.map((trait) => (
        <span key={trait} {...stylex.props(styles.trait, !readOnly && styles.traitEditable)}>
          {trait}
          {readOnly ? null : (
            <button
              aria-label={t('characterCard.traits.remove', { name: trait })}
              type={'button'}
              {...stylex.props(styles.remove)}
              onClick={() => void save(traits.filter((item) => item !== trait)).catch(() => {})}
            >
              <XIcon size={'1em'} />
            </button>
          )}
        </span>
      ))}
      {readOnly || traits.length >= AGENT_PERSONA_TRAIT_COUNT ? null : (
        <span {...stylex.props(styles.add)}>
          <span aria-hidden {...stylex.props(styles.mirror)}>
            {draft || placeholder}{' '}
          </span>
          <input
            aria-label={t('characterCard.traits.label')}
            placeholder={placeholder}
            value={draft}
            {...stylex.props(styles.field)}
            onBlur={() => void add()}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
              event.preventDefault();
              void add();
            }}
          />
        </span>
      )}
    </div>
  );
});

Traits.displayName = 'CharacterCardTraits';
