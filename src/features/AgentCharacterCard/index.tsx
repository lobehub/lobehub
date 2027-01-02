'use client';

import { agentDisplayName } from '@lobechat/types';
import { ActionIcon, Button, DropdownMenu, Flexbox, Image, Spin } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { MoreHorizontal, Share2Icon, Trash2, UploadIcon, WandSparkles } from 'lucide-react';
import type { CSSProperties } from 'react';
import { memo, useRef } from 'react';
import { useTranslation } from 'react-i18next';

import { AgentEmojiPacks } from '@/business/client/features/AgentEmojiPacks';
import { AgentProfileArtwork, resolveAgentBackground } from '@/features/AgentProfileArtwork';
import { openFilePicker } from '@/features/AgentProfileArtwork/utils';
import AgentProfileTabs, { AGENT_PROFILE_TABS_CENTER_STYLE } from '@/features/AgentProfileTabs';
import AgentLobePet from '@/features/AgentSetting/AgentLobePet';
import AgentOpening from '@/features/AgentSetting/AgentOpening';
import AgentSpeaking from '@/features/AgentSetting/AgentSpeaking';
import NavHeader from '@/features/NavHeader';
import WideScreenContainer from '@/features/WideScreenContainer';
import { useGlobalStore } from '@/store/global';
import { globalGeneralSelectors } from '@/store/global/selectors';
import { useHeaderActionSize } from '@/styles/density';
import { isMobileSurface } from '@/utils/mobileSurface';

import { sheetSize } from './layout.stylex';
import { sheetMarker } from './markers.stylex';
import { paper } from './paper.stylex';
import { Poster } from './Poster';
import { openCharacterCardShare } from './Share';
import { DEFAULT_PAPER_COLOR, SHEET_IMAGE_STYLE, useSheetPaperColor } from './sheetPaper';
import { useCharacterCard } from './useCharacterCard';

/** A card on a phone, or in a page that narrow. */
const NARROW = '@container (max-width: 640px)';

/** Buttons on the picture take the ink of the card: the app's own vanish on it in dark mode. */
const ON_PAPER = { background: 'var(--card-action-fill)', color: 'var(--card-action-ink)' };
/** Same for the icons of the header, which read their colours from the theme. */
const TOOLBAR_ON_PAPER = {
  '--lobe-color-fill-secondary': 'rgb(34 38 42 / 8%)',
  '--lobe-color-text': '#22262a',
  '--lobe-color-text-secondary': '#4d5a5c',
  '--lobe-color-text-tertiary': '#4d5a5c',
} as CSSProperties;
/** Over a cover, which is dimmed at its top. */
const TOOLBAR_ON_COVER = {
  '--lobe-color-fill-secondary': 'rgb(255 255 255 / 20%)',
  '--lobe-color-text': '#fff',
  '--lobe-color-text-secondary': '#fff',
  '--lobe-color-text-tertiary': '#fff',
} as CSSProperties;
/** The bar lies over the name and lets clicks through to it, except on its own buttons. */
const TOOLBAR_SLOTS = {
  left: { pointerEvents: 'auto' },
  right: { pointerEvents: 'auto' },
} satisfies Record<string, CSSProperties>;

const styles = stylex.create({
  // Over a corner of the picture. On a narrow card they would cover the faces, so there they
  // stand below it.
  actions: {
    '--card-action-fill': {
      default: 'rgb(34 38 42 / 78%)',
      [NARROW]: 'rgb(34 38 42 / 8%)',
    },
    '--card-action-ink': { default: '#fff', [NARROW]: '#22262a' },
    'position': { default: 'absolute', [NARROW]: 'static' },
    'insetBlockStart': '16px',
    'insetInlineEnd': '16px',
    'justifyContent': 'center',
    'paddingBlockStart': { default: 0, [NARROW]: '12px' },
    'opacity': {
      'default': 0,
      ':focus-within': 1,
      '@media (hover: none)': 1,
      [NARROW]: 1,
      [stylex.when.ancestor(':hover', sheetMarker)]: 1,
    },
    'transitionDuration': cssVar.motionDurationMid,
    'transitionProperty': 'opacity',
  },
  empty: {
    aspectRatio: 'auto',
    minHeight: '240px',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadiusLG,
    borderStyle: 'dashed',
    borderWidth: '1px',
  },
  mobileHeader: {
    position: 'sticky',
    zIndex: 10,
    insetBlockStart: 0,
    // The card follows it without the gap between the sections.
    marginBlockEnd: '-32px',
    backgroundColor: cssVar.colorBgLayout,
  },
  picture: { position: 'relative' },
  sheet: {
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
  // Bound by its width: a bound on the height would let the picture overflow onto the name.
  sheetPrinted: { width: '100%', maxWidth: sheetSize.maxWidth, marginInline: 'auto' },
});

const AgentCharacterCard = memo(() => {
  const { t } = useTranslation(['setting', 'common']);
  const card = useCharacterCard();
  const { meta, profile, readOnly } = card;
  const actionSize = useHeaderActionSize(true);
  const locale = useGlobalStore(globalGeneralSelectors.currentLanguage);
  const inputRef = useRef<HTMLInputElement>(null);

  const sheet = card.generating ? undefined : profile?.characterSheet;
  const paperColor = useSheetPaperColor(sheet) ?? DEFAULT_PAPER_COLOR;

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
            {t(card.writing ? 'characterCard.writing' : 'characterCard.drawing')}
          </div>
          <Button variant={'secondary'} onClick={card.cancel}>
            {t('settingAgent.artwork.cancel')}
          </Button>
        </Flexbox>
      );

    if (sheet)
      return (
        <Image
          alt={t('characterCard.sheetAlt', { name: agentDisplayName(meta) })}
          src={sheet}
          variant={'borderless'}
          styles={{
            image: SHEET_IMAGE_STYLE,
            wrapper: { background: 'transparent', height: '100%', width: '100%' },
          }}
        />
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

  const picture =
    sheet || !readOnly ? (
      <div {...stylex.props(styles.picture, !!sheet && styles.sheetPrinted, sheetMarker)}>
        <div {...stylex.props(styles.sheet, !sheet && !card.generating && styles.empty)}>
          {renderSheet()}
        </div>
        {sheet && !readOnly ? (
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
        ) : null}
      </div>
    ) : null;

  const hasCover = !!resolveAgentBackground(meta.backgroundColor);
  // The avatar and the cover are what others meet first, so they open the page.
  const artwork =
    readOnly && !hasCover ? null : (
      <AgentProfileArtwork
        agentId={card.agentId}
        avatar={meta.avatar}
        background={meta.backgroundColor}
        canEdit={!readOnly}
        cardColor={sheet && paperColor}
        characterStyle={card.knownStyle}
        description={meta.description}
        inset={'var(--card-text-inset, 0px)'}
        key={card.agentId}
        locale={locale}
        name={meta.name}
        storedAvatar={card.storedAvatar}
        systemRole={card.systemRole}
        title={meta.title}
        onAvatarChange={(avatar) => void card.saveMeta(card.agentId, { avatar })}
        onBackgroundChange={(backgroundColor) =>
          void card.saveMeta(card.agentId, { backgroundColor })
        }
      />
    );
  const toolbarOnCover = !!sheet && (hasCover || card.coverActive);
  // A cover that is being drawn, or failed, is a panel in the colours of the app.
  const toolbarStyle =
    !sheet || card.coverActive ? undefined : hasCover ? TOOLBAR_ON_COVER : TOOLBAR_ON_PAPER;

  const mobile = isMobileSurface();
  const header = (
    <NavHeader
      style={mobile ? undefined : toolbarStyle}
      styles={mobile ? { center: AGENT_PROFILE_TABS_CENTER_STYLE } : TOOLBAR_SLOTS}
      right={
        sheet ? (
          <ActionIcon
            aria-label={t('characterCard.share.title')}
            icon={Share2Icon}
            size={actionSize}
            title={t('characterCard.share.title')}
            onClick={() => openCharacterCardShare({ meta, paperColor, profile, sheet })}
          />
        ) : undefined
      }
    >
      {/* Desktop switches the pages from its sidebar. */}
      {mobile ? <AgentProfileTabs active={'character'} agentId={card.agentId} /> : undefined}
    </NavHeader>
  );

  return (
    <Flexbox gap={32}>
      {/* On a phone it is the only way back and to the other pages, so it stays while reading. */}
      {mobile ? <div {...stylex.props(styles.mobileHeader)}>{header}</div> : null}
      <Poster
        artwork={artwork}
        meta={meta}
        paperColor={sheet && paperColor}
        picture={picture}
        profile={profile}
        readOnly={readOnly}
        toolbar={mobile ? undefined : header}
        toolbarOnCover={toolbarOnCover}
        onSave={card.save}
      />
      <WideScreenContainer gap={32}>
        <AgentEmojiPacks agentId={card.agentId} readOnly={readOnly} />
        <Flexbox>
          <AgentSpeaking />
          <AgentOpening />
        </Flexbox>
        <AgentLobePet agentId={card.agentId} />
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
