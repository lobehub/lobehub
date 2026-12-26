'use client';

import { CHARACTER_SHEET_PAPER_COLOR } from '@lobechat/prompts';
import type { AgentCharacterNote } from '@lobechat/types';
import { AGENT_CHARACTER_NOTE_COUNT, agentDisplayName } from '@lobechat/types';
import { Button, DropdownMenu, Flexbox, Image, Spin, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { MoreHorizontal, Trash2, UploadIcon, WandSparkles } from 'lucide-react';
import { memo, useRef } from 'react';
import { useTranslation } from 'react-i18next';

import { openFilePicker } from '@/features/AgentProfileArtwork/utils';
import { isCharacterTextIncomplete } from '@/services/artworkGeneration/characterCardText';
import { sx } from '@/styles/sx';

import { Facts } from './Facts';
import { paper } from './paper.stylex';
import { PaperText } from './PaperText';
import { useSheetPaperColor } from './sheetPaper';
import { useCharacterCard } from './useCharacterCard';

const NARROW = '@container (max-width: 640px)';

/** Dissolves the picture's border into the paper, for the rest of the colour difference. */
const EDGE_FADE =
  'linear-gradient(to right, transparent, #000 1.2%, #000 98.8%, transparent), linear-gradient(to bottom, transparent, #000 1.2%, #000 98.8%, transparent)';

/** Buttons on the card take its ink: the app theme's own would vanish on the paper in dark mode. */
const ON_PAPER = {
  primary: { background: '#22262a', color: CHARACTER_SHEET_PAPER_COLOR },
  secondary: { background: 'rgb(34 38 42 / 8%)', color: '#22262a' },
};

const styles = stylex.create({
  card: {
    containerType: 'inline-size',
    overflow: 'hidden',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadiusLG,
    borderStyle: 'solid',
    borderWidth: '1px',
    color: paper.ink,
    // The browser's own controls (caret, selection) follow the paper, not the app theme.
    colorScheme: 'light',
  },
  catchphrase: {
    flexGrow: '1',
    flexShrink: '1',
    flexBasis: '240px',
    fontFamily: paper.serif,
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
    paddingBlockStart: { default: '34px', [NARROW]: '24px' },
    paddingInline: { default: '40px', [NARROW]: '24px' },
  },
  name: {
    margin: 0,
    fontFamily: paper.serif,
    fontSize: { default: '52px', [NARROW]: '36px' },
    fontWeight: 700,
    lineHeight: 1.1,
    letterSpacing: '0.06em',
    overflowWrap: 'anywhere',
  },
  note: {
    minWidth: 0,
    paddingBlockStart: '10px',
    borderBlockStartColor: paper.ink,
    borderBlockStartStyle: 'solid',
    borderBlockStartWidth: '2px',
    fontSize: '14px',
    lineHeight: 1.65,
  },
  notes: {
    display: 'grid',
    gridTemplateColumns: { default: 'repeat(4, minmax(0, 1fr))', [NARROW]: '1fr 1fr' },
    gap: '24px',
    paddingBlockEnd: { default: '36px', [NARROW]: '24px' },
    paddingInline: { default: '40px', [NARROW]: '24px' },
  },
  noteTitle: { fontWeight: 600, color: paper.heading },
  role: { fontSize: '15px', lineHeight: 1.6, color: paper.secondary },
  sheet: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    aspectRatio: '3 / 2',
    paddingBlock: '8px',
    paddingInline: { default: '28px', [NARROW]: '12px' },
  },
  sheetHint: {
    maxWidth: '420px',
    color: paper.secondary,
    textAlign: 'center',
    textWrap: 'balance',
  },
});

const AgentCharacterCard = memo(() => {
  const { t } = useTranslation('setting');
  const card = useCharacterCard();
  const { meta, profile, readOnly } = card;
  const inputRef = useRef<HTMLInputElement>(null);

  const sheet = profile?.characterSheet;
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

  const upload = () => inputRef.current && openFilePicker(inputRef.current);
  const renderGenerate = (label: string, onPaper?: boolean) =>
    card.canGenerate ? (
      <Button
        disabled={card.busy || card.uploading}
        icon={WandSparkles}
        style={onPaper ? ON_PAPER.primary : undefined}
        variant={'secondary'}
        onClick={() => void card.generate()}
      >
        {label}
      </Button>
    ) : null;
  const renderUpload = (onPaper?: boolean) => (
    <Button
      disabled={card.busy}
      icon={UploadIcon}
      loading={card.uploading}
      style={onPaper ? ON_PAPER.secondary : undefined}
      variant={'secondary'}
      onClick={upload}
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
          <Button style={ON_PAPER.secondary} variant={'secondary'} onClick={card.cancel}>
            {t('settingAgent.artwork.cancel')}
          </Button>
        </Flexbox>
      );

    if (card.failed)
      return (
        <Flexbox align={'center'} gap={12}>
          <div {...stylex.props(styles.sheetHint)}>{t('settingAgent.artwork.generateFailed')}</div>
          <Flexbox horizontal gap={8}>
            {renderGenerate(t('settingAgent.artwork.retry'), true)}
            {renderUpload(true)}
          </Flexbox>
        </Flexbox>
      );

    if (sheet)
      return (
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
      );

    if (readOnly) return null;

    return (
      <Flexbox align={'center'} gap={16}>
        <div {...stylex.props(styles.sheetHint)}>
          {t(card.canGenerate ? 'characterCard.emptyHint' : 'characterCard.emptyUploadHint')}
        </div>
        <Flexbox horizontal gap={8}>
          {renderGenerate(t('characterCard.generate'), true)}
          {renderUpload(true)}
        </Flexbox>
      </Flexbox>
    );
  };

  return (
    <Flexbox gap={12}>
      <Flexbox horizontal align={'center'} gap={12} justify={'space-between'}>
        <Text type={'secondary'}>{t('characterCard.desc')}</Text>
        {sheet && !readOnly && !card.generating && !card.failed ? (
          <Flexbox horizontal flex={'none'} gap={8}>
            {renderGenerate(t('characterCard.redraw'))}
            {renderUpload()}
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
                variant={'secondary'}
              />
            </DropdownMenu>
          </Flexbox>
        ) : null}
      </Flexbox>
      <div {...sx(styles.card, { backgroundColor: paperColor })}>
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
        <div {...stylex.props(styles.sheet)}>{renderSheet()}</div>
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
