'use client';

import { CHARACTER_SHEET_PAPER_COLOR } from '@lobechat/prompts';
import type { AgentCharacterNote } from '@lobechat/types';
import { AGENT_CHARACTER_NOTE_COUNT, agentDisplayName } from '@lobechat/types';
import { Button, DropdownMenu, Flexbox, Image, Spin } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { MoreHorizontal, Trash2, UploadIcon, WandSparkles } from 'lucide-react';
import { memo, useRef } from 'react';
import { useTranslation } from 'react-i18next';

import { AgentEmojiPacks } from '@/business/client/features/AgentEmojiPacks';
import { openFilePicker } from '@/features/AgentProfileArtwork/utils';
import AgentSpeaking from '@/features/AgentSetting/AgentSpeaking';
import WideScreenContainer from '@/features/WideScreenContainer';
import { isCharacterTextIncomplete } from '@/services/artworkGeneration/characterCardText';
import { sx } from '@/styles/sx';

import { Facts } from './Facts';
import { sheetMarker } from './markers.stylex';
import { paper } from './paper.stylex';
import { PaperText } from './PaperText';
import { printed } from './printed';
import { useSheetPaperColor } from './sheetPaper';
import { useCharacterCard } from './useCharacterCard';

const NARROW = '@container (max-width: 640px)';

/** Dissolves the picture's border into the paper, for the rest of the colour difference. */
const EDGE_FADE =
  'linear-gradient(to right, transparent, #000 1.2%, #000 98.8%, transparent), linear-gradient(to bottom, transparent, #000 1.2%, #000 98.8%, transparent)';

/** Buttons over the picture take the ink of the card: the app's own vanish on it in dark mode. */
const ON_PAPER = { background: 'rgb(34 38 42 / 78%)', color: '#fff' };

const SERIF = "'Songti SC', 'Noto Serif CJK SC', 'Noto Serif SC', Georgia, serif";

const styles = stylex.create({
  blank: { marginBlockStart: '16px' },
  actions: {
    position: 'absolute',
    insetBlockStart: '16px',
    insetInlineEnd: '16px',
    opacity: {
      'default': 0,
      ':focus-within': 1,
      '@media (hover: none)': 1,
      [stylex.when.ancestor(':hover', sheetMarker)]: 1,
    },
    transitionDuration: cssVar.motionDurationMid,
    transitionProperty: 'opacity',
  },
  card: {
    containerType: 'inline-size',
    color: paper.ink,
  },
  // The browser's own controls (caret, selection) follow the paper, not the app theme.
  cardPrinted: { colorScheme: 'light' },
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
  empty: {
    aspectRatio: 'auto',
    minHeight: '240px',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadiusLG,
    borderStyle: 'dashed',
    borderWidth: '1px',
  },
  header: {
    display: 'flex',
    flexWrap: 'wrap',
    rowGap: '12px',
    columnGap: '22px',
    alignItems: 'flex-end',
    paddingBlockEnd: '24px',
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
  },
  noteTitle: { fontWeight: 600, color: paper.heading },
  role: { fontSize: '15px', lineHeight: 1.6, color: paper.secondary },
  sheet: {
    position: 'relative',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    aspectRatio: '3 / 2',
  },
  sheetHint: {
    maxWidth: '420px',
    color: paper.secondary,
    textAlign: 'center',
    textWrap: 'balance',
  },
  // Edge to edge, but never taller than the page: beyond that the paper carries on beside it.
  sheetPrinted: { width: '100%', maxHeight: 'calc(100dvh - 120px)' },
  textPrinted: { paddingBlockEnd: { default: '40px', [NARROW]: '24px' } },
});

const AgentCharacterCard = memo(() => {
  const { t } = useTranslation('setting');
  const card = useCharacterCard();
  const { meta, profile, readOnly } = card;
  const inputRef = useRef<HTMLInputElement>(null);

  const sheet = card.generating ? undefined : profile?.characterSheet;
  const paperColor = useSheetPaperColor(sheet) ?? CHARACTER_SHEET_PAPER_COLOR;
  const notes = Array.from(
    { length: AGENT_CHARACTER_NOTE_COUNT },
    (_, index): AgentCharacterNote =>
      profile?.characterNotes?.[index] ?? { description: '', title: '' },
  );
  const saveNote = (index: number, patch: Partial<AgentCharacterNote>) => {
    const next = notes.map((note, i) => (i === index ? { ...note, ...patch } : note));
    // Only the tail goes: dropping an empty one in the middle would move the notes after it.
    const last = next.findLastIndex((note) => note.title || note.description);

    return card.save({ characterNotes: last < 0 ? undefined : next.slice(0, last + 1) });
  };

  const renderGenerate = (label: string, style?: typeof ON_PAPER) =>
    card.canGenerate ? (
      <Button
        disabled={card.busy || card.uploading}
        icon={WandSparkles}
        style={style}
        type={style ? undefined : 'primary'}
        variant={style ? 'secondary' : undefined}
        onClick={() => void card.generate()}
      >
        {label}
      </Button>
    ) : null;
  const renderUpload = (style?: typeof ON_PAPER) => (
    <Button
      disabled={card.busy}
      icon={UploadIcon}
      loading={card.uploading}
      style={style}
      variant={'secondary'}
      onClick={() => inputRef.current && openFilePicker(inputRef.current)}
    >
      {t('characterCard.upload')}
    </Button>
  );

  const renderSheet = () => {
    if (card.generating)
      return (
        <Flexbox align={'center'} gap={12}>
          <Spin size="large" variant="network" />
          <div {...stylex.props(styles.sheetHint)}>
            {t(
              isCharacterTextIncomplete(profile)
                ? 'characterCard.writing'
                : 'characterCard.drawing',
            )}
          </div>
          <Button variant={'secondary'} onClick={card.cancel}>
            {t('settingAgent.artwork.cancel')}
          </Button>
        </Flexbox>
      );

    if (sheet)
      return (
        <>
          <Image
            alt={t('characterCard.sheetAlt', { name: agentDisplayName(meta) })}
            src={sheet}
            variant={'borderless'}
            styles={{
              image: {
                height: '100%',
                maskComposite: 'intersect',
                maskImage: EDGE_FADE,
                objectFit: 'contain',
                width: '100%',
              },
              wrapper: { background: 'transparent', height: '100%', width: '100%' },
            }}
          />
          {readOnly ? null : (
            <Flexbox horizontal gap={8} {...stylex.props(styles.actions)}>
              {renderGenerate(t('characterCard.redraw'), ON_PAPER)}
              {renderUpload(ON_PAPER)}
              <DropdownMenu
                items={[
                  {
                    danger: true,
                    icon: Trash2,
                    key: 'remove',
                    label: t('characterCard.remove'),
                    onClick: () => void card.save({ characterSheet: undefined }).catch(() => {}),
                  },
                ]}
              >
                <Button
                  aria-label={t('characterCard.more')}
                  disabled={card.busy}
                  icon={MoreHorizontal}
                  style={ON_PAPER}
                  variant={'secondary'}
                />
              </DropdownMenu>
            </Flexbox>
          )}
        </>
      );

    const emptyHint = card.canGenerate
      ? 'characterCard.emptyHint'
      : 'characterCard.emptyUploadHint';

    return (
      <Flexbox align={'center'} gap={16}>
        <div {...stylex.props(styles.sheetHint)}>
          {t(card.failed ? 'settingAgent.artwork.generateFailed' : emptyHint)}
        </div>
        <Flexbox horizontal gap={8}>
          {renderGenerate(t(card.failed ? 'settingAgent.artwork.retry' : 'characterCard.generate'))}
          {renderUpload()}
        </Flexbox>
      </Flexbox>
    );
  };

  return (
    <Flexbox gap={32}>
      <div
        {...sx(
          styles.card,
          sheet && printed,
          sheet && styles.cardPrinted,
          sheet && { backgroundColor: paperColor },
        )}
      >
        {sheet ? (
          <div {...stylex.props(styles.sheet, styles.sheetPrinted, sheetMarker)}>
            {renderSheet()}
          </div>
        ) : null}
        <WideScreenContainer>
          {sheet || readOnly ? null : (
            <div {...stylex.props(styles.sheet, styles.blank, !card.generating && styles.empty)}>
              {renderSheet()}
            </div>
          )}
          <div {...stylex.props(!!sheet && styles.textPrinted)}>
            <div {...stylex.props(styles.header)}>
              <h1 {...stylex.props(styles.name)}>{agentDisplayName(meta)}</h1>
              <div {...stylex.props(styles.role)}>
                {meta.name && meta.title ? <div>{meta.title}</div> : null}
                <Facts profile={profile} readOnly={readOnly} onSave={card.save} />
              </div>
              <PaperText
                label={t('characterCard.catchphrase')}
                maxLength={80}
                placeholder={t('characterCard.catchphrasePlaceholder')}
                readOnly={readOnly}
                value={profile?.catchphrase}
                xstyle={styles.catchphrase}
                onSave={(catchphrase) => card.save({ catchphrase })}
              />
            </div>
            <div {...stylex.props(styles.notes)}>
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
          </div>
        </WideScreenContainer>
      </div>
      <WideScreenContainer gap={32}>
        <AgentEmojiPacks agentId={card.agentId} readOnly={readOnly} />
        <AgentSpeaking />
      </WideScreenContainer>
      <input
        hidden
        accept={'image/*'}
        ref={inputRef}
        type={'file'}
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file) void card.upload(file);
        }}
      />
    </Flexbox>
  );
});

AgentCharacterCard.displayName = 'AgentCharacterCard';

export default AgentCharacterCard;
