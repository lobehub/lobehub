import type { AgentCharacterNote, AgentProfile } from '@lobechat/types';
import { AGENT_CHARACTER_NOTE_COUNT, agentDisplayName } from '@lobechat/types';
import * as stylex from '@stylexjs/stylex';
import type { ReactNode } from 'react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import WideScreenContainer from '@/features/WideScreenContainer';
import { sx } from '@/styles/sx';

import { Facts } from './Facts';
import { sheetSize } from './layout.stylex';
import { paper } from './paper.stylex';
import { PaperText } from './PaperText';
import { printed } from './printed';
import { Traits } from './Traits';

const NARROW = '@container (max-width: 640px)';

const SERIF = "'Songti SC', 'Noto Serif CJK SC', 'Noto Serif SC', Georgia, serif";

const styles = stylex.create({
  // Lines the avatar up with the text below, whose column is centered once the page is wider.
  artworkPrinted: {
    '--card-text-inset': {
      default: `calc(max(0px, (100% - ${sheetSize.maxWidth}) / 2) + 40px)`,
      [NARROW]: '20px',
    },
  },
  card: { containerType: 'inline-size', color: paper.ink },
  // The browser's own controls (caret, selection) follow the paper, not the app theme.
  cardPrinted: { position: 'relative', colorScheme: 'light' },
  catchphrase: {
    flexGrow: '1',
    flexShrink: '1',
    flexBasis: '240px',
    fontFamily: SERIF,
    fontSize: '20px',
    lineHeight: 1.5,
    color: paper.accent,
    textAlign: { default: 'end', [NARROW]: 'start' },
  },
  header: {
    display: 'flex',
    flexWrap: 'wrap',
    rowGap: '12px',
    columnGap: '22px',
    alignItems: 'flex-end',
    paddingBlockEnd: '20px',
    paddingBlockStart: '20px',
  },
  name: {
    margin: 0,
    fontFamily: SERIF,
    fontSize: { default: '44px', [NARROW]: '32px' },
    fontWeight: 700,
    lineHeight: 1.1,
    letterSpacing: '0.06em',
    overflowWrap: 'anywhere',
  },
  note: {
    minWidth: 0,
    paddingBlockStart: '10px',
    borderBlockStartColor: paper.line,
    borderBlockStartStyle: 'solid',
    borderBlockStartWidth: '2px',
    fontSize: '14px',
    lineHeight: 1.65,
  },
  notes: {
    display: 'grid',
    gridTemplateColumns: { default: 'repeat(4, minmax(0, 1fr))', [NARROW]: '1fr 1fr' },
    gap: '24px',
    paddingBlockStart: '20px',
  },
  notesPrinted: { paddingBlockEnd: { default: '40px', [NARROW]: '24px' } },
  noteTitle: { fontWeight: 600, color: paper.heading },
  role: {
    // A little wider than its text: in the shared picture Safari breaks a line that fits exactly.
    flexGrow: 0.05,
    fontSize: '15px',
    lineHeight: 1.6,
    color: paper.secondary,
  },
  // As wide as the picture, which is never taller than the page.
  textPrinted: {
    width: '100%',
    maxWidth: sheetSize.maxWidth,
    marginInline: 'auto',
    paddingInline: { default: '40px', [NARROW]: '20px' },
  },
  // The cover spans the sheet, so the buttons always fit over it.
  toolbarOnCover: { position: 'absolute' },
  // Its buttons sit in the margins beside the name; a narrow sheet has no room there.
  toolbarPrinted: {
    position: { default: 'absolute', [NARROW]: 'static' },
    zIndex: 4,
    insetBlockStart: 0,
    insetInline: 0,
    pointerEvents: 'none',
  },
});

interface PosterProps {
  /** Avatar and cover, above the name. */
  artwork?: ReactNode;
  meta: { name?: string | null; title?: string | null };
  onSave: (patch: Partial<AgentProfile>) => Promise<void>;
  /** The colour of its paper; without one it is part of the page. */
  paperColor?: string;
  picture?: ReactNode;
  profile?: AgentProfile;
  readOnly?: boolean;
  /** Controls above the name, on the paper. */
  toolbar?: ReactNode;
  /** The toolbar lies over the cover picture. */
  toolbarOnCover?: boolean;
}

/** The character sheet: name and catchphrase, the picture, then the notes. */
export const Poster = memo<PosterProps>(
  ({ artwork, meta, onSave, paperColor, picture, profile, readOnly, toolbar, toolbarOnCover }) => {
    const { t } = useTranslation('setting');
    const isPrinted = !!paperColor;
    const notes = Array.from(
      { length: AGENT_CHARACTER_NOTE_COUNT },
      (_, index): AgentCharacterNote =>
        profile?.characterNotes?.[index] ?? { description: '', title: '' },
    );
    const saveNote = (index: number, patch: Partial<AgentCharacterNote>) => {
      const next = notes.map((note, i) => (i === index ? { ...note, ...patch } : note));
      // Only the tail goes: dropping an empty one in the middle would move the notes after it.
      const last = next.findLastIndex((note) => note.title || note.description);

      return onSave({ characterNotes: last < 0 ? undefined : next.slice(0, last + 1) });
    };

    return (
      <div
        {...sx(
          styles.card,
          isPrinted && printed,
          isPrinted && styles.cardPrinted,
          isPrinted && { backgroundColor: paperColor },
        )}
      >
        {isPrinted ? (
          <div {...stylex.props(styles.toolbarPrinted, toolbarOnCover && styles.toolbarOnCover)}>
            {toolbar}
          </div>
        ) : (
          toolbar
        )}
        {isPrinted && <div {...stylex.props(styles.artworkPrinted)}>{artwork}</div>}
        <WideScreenContainer fullWidth={isPrinted}>
          {!isPrinted && artwork}
          <div {...stylex.props(styles.header, isPrinted && styles.textPrinted)}>
            <h1 {...stylex.props(styles.name)}>{agentDisplayName(meta)}</h1>
            <div {...stylex.props(styles.role)}>
              {meta.name && meta.title ? <div>{meta.title}</div> : null}
              <Facts profile={profile} readOnly={readOnly} onSave={onSave} />
              <Traits profile={profile} readOnly={readOnly} onSave={onSave} />
            </div>
            <PaperText
              label={t('characterCard.catchphrase')}
              maxLength={80}
              placeholder={t('characterCard.catchphrasePlaceholder')}
              readOnly={readOnly}
              value={profile?.catchphrase}
              xstyle={styles.catchphrase}
              onSave={(catchphrase) => onSave({ catchphrase })}
            />
          </div>
          {picture}
          <div
            {...stylex.props(
              styles.notes,
              isPrinted && styles.textPrinted,
              isPrinted && styles.notesPrinted,
            )}
          >
            {notes.map((note, index) =>
              readOnly && !note.title && !note.description ? null : (
                <div key={index} {...stylex.props(styles.note)}>
                  <PaperText
                    label={t('characterCard.noteTitle', { index: index + 1 })}
                    maxLength={40}
                    placeholder={t(index < 2 ? 'characterCard.habit' : 'characterCard.object')}
                    readOnly={readOnly}
                    value={note.title}
                    xstyle={styles.noteTitle}
                    onSave={(title) => saveNote(index, { title })}
                  />
                  <PaperText
                    label={t('characterCard.noteDescription', { index: index + 1 })}
                    maxLength={160}
                    readOnly={readOnly}
                    value={note.description}
                    placeholder={t(
                      index < 2
                        ? 'characterCard.habitPlaceholder'
                        : 'characterCard.objectPlaceholder',
                    )}
                    onSave={(description) => saveNote(index, { description })}
                  />
                </div>
              ),
            )}
          </div>
        </WideScreenContainer>
      </div>
    );
  },
);

Poster.displayName = 'CharacterPoster';
