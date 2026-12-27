import type { AgentArtworkStyle } from '@lobechat/prompts';
import { Button, Flexbox, Input, Popover, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { ChevronDown, ChevronUp, WandSparkles } from 'lucide-react';
import type { ReactElement } from 'react';
import { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { STYLE_GALLERY } from '@/features/ArtworkStudio/styleGallery';

import { CHARACTER_STYLE, type CoverStyle, coverStylePreviewUrl, coverStyles } from './coverStyles';

const DIRECTION_MAX_LENGTH = 200;

const styles = stylex.create({
  badge: {
    position: 'absolute',
    insetBlockEnd: '4px',
    insetInlineStart: '4px',
    paddingInline: '6px',
    borderRadius: cssVar.borderRadiusSM,
    fontSize: '11px',
    lineHeight: '18px',
    color: '#fff',
    // Any picture may lie behind it.
    backgroundColor: 'rgb(0 0 0 / 60%)',
  },
  gallery: {
    display: 'grid',
    gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
    gap: '8px',
    overflowY: 'auto',
    maxHeight: '264px',
  },
  label: {
    overflow: 'hidden',
    display: 'block',
    paddingBlockStart: '3px',
    fontSize: '12px',
    lineHeight: '18px',
    textAlign: 'center',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  picture: { position: 'relative', display: 'block' },
  thumb: {
    display: 'block',
    objectFit: 'cover',
    width: '100%',
    aspectRatio: '5 / 2',
    borderRadius: cssVar.borderRadius,
  },
  tile: {
    cursor: 'pointer',
    minWidth: 0,
    padding: '3px',
    borderColor: 'transparent',
    borderRadius: cssVar.borderRadiusLG,
    borderStyle: 'solid',
    borderWidth: '1px',
    fontFamily: 'inherit',
    color: cssVar.colorTextSecondary,
    backgroundColor: {
      'default': 'transparent',
      ':hover': cssVar.colorFillTertiary,
    },
  },
  tilePicked: {
    borderColor: cssVar.colorPrimary,
    fontWeight: 600,
    color: cssVar.colorText,
    backgroundColor: cssVar.colorFillTertiary,
  },
});

export interface CoverRequest {
  /** What to paint, in the user's words; empty leaves it to the character card. */
  direction: string;
  style: CoverStyle;
}

export interface CoverCharacter {
  /** It has a character card, rather than only an avatar. */
  hasCard: boolean;
  /** Its picture, shown for the style when the preset is not known. */
  image?: string;
  /** The preset it was drawn with, when it is known. */
  style?: AgentArtworkStyle;
}

interface CoverGeneratorProps {
  /** Whose style a cover follows unless another one is picked. */
  character?: CoverCharacter;
  /** The button that opens it. */
  children: ReactElement;
  /** A cover is there already, and stays until the new one is done. */
  hasCover: boolean;
  onChange: (request: CoverRequest) => void;
  onGenerate: (request: CoverRequest) => void;
  onOpenChange?: (open: boolean) => void;
  request: CoverRequest;
}

/** Picks the look and the place of a cover. Nothing is drawn before the button is pressed. */
export const CoverGenerator = memo<CoverGeneratorProps>(
  ({ character, children, hasCover, onChange, onGenerate, onOpenChange, request }) => {
    const { t } = useTranslation('setting');
    const [open, setOpen] = useState(false);
    const [expanded, setExpanded] = useState(false);
    const changeOpen = (next: boolean) => {
      setOpen(next);
      onOpenChange?.(next);
    };
    const generate = () => {
      changeOpen(false);
      onGenerate(request);
    };
    const followLabel = t(
      character?.hasCard
        ? 'settingAgent.artwork.background.followCard'
        : 'settingAgent.artwork.background.followAvatar',
    );

    const renderStyle = (style: CoverStyle) => {
      const preset = style === CHARACTER_STYLE ? character?.style : style;
      const picked = style === request.style;

      return (
        <button
          aria-checked={picked}
          key={style}
          role={'radio'}
          type={'button'}
          {...stylex.props(styles.tile, picked && styles.tilePicked)}
          onClick={() => onChange({ ...request, style })}
        >
          <span {...stylex.props(styles.picture)}>
            <img
              alt={''}
              loading={'lazy'}
              src={preset ? coverStylePreviewUrl(preset) : character?.image}
              {...stylex.props(styles.thumb)}
            />
            {style === CHARACTER_STYLE && preset ? (
              <span {...stylex.props(styles.badge)}>{followLabel}</span>
            ) : null}
          </span>
          <span {...stylex.props(styles.label)}>
            {preset ? t(`artworkStudio.style.${preset}`) : followLabel}
          </span>
        </button>
      );
    };

    return (
      <Popover
        open={open}
        placement={'bottomRight'}
        trigger={'click'}
        content={
          <Flexbox gap={16} style={{ maxWidth: '100%' }} width={400}>
            <Flexbox gap={8}>
              <Flexbox horizontal align={'center'} justify={'space-between'}>
                <Text>{t('settingAgent.artwork.styleMenu')}</Text>
                <Button
                  aria-expanded={expanded}
                  icon={expanded ? ChevronUp : ChevronDown}
                  iconPosition={'end'}
                  size={'small'}
                  variant={'text'}
                  onClick={() => setExpanded(!expanded)}
                >
                  {expanded
                    ? t('artworkStudio.style.showLess')
                    : t('artworkStudio.style.showAll', { total: STYLE_GALLERY.length })}
                </Button>
              </Flexbox>
              <div
                aria-label={t('settingAgent.artwork.styleMenu')}
                role={'radiogroup'}
                {...stylex.props(styles.gallery)}
              >
                {coverStyles({
                  characterStyle: character?.style,
                  expanded,
                  hasCharacter: !!character,
                  picked: request.style,
                }).map(renderStyle)}
              </div>
            </Flexbox>
            <Flexbox gap={8}>
              <Text>{t('settingAgent.artwork.background.place')}</Text>
              <Input
                aria-label={t('settingAgent.artwork.background.place')}
                maxLength={DIRECTION_MAX_LENGTH}
                placeholder={t('settingAgent.artwork.background.placePlaceholder')}
                value={request.direction}
                onChange={(event) => onChange({ ...request, direction: event.target.value })}
                onKeyDown={(event) => {
                  // Enter also confirms the words an input method suggests.
                  if (event.key === 'Enter' && !event.nativeEvent.isComposing) generate();
                }}
              />
            </Flexbox>
            <Flexbox gap={8}>
              <Button block icon={WandSparkles} type={'primary'} onClick={generate}>
                {t(
                  hasCover
                    ? 'settingAgent.artwork.background.regenerate'
                    : 'settingAgent.artwork.background.generate',
                )}
              </Button>
              <Text fontSize={12} type={'secondary'}>
                {t(
                  hasCover
                    ? 'settingAgent.artwork.background.regenerateHint'
                    : 'settingAgent.artwork.background.generateHint',
                )}
              </Text>
            </Flexbox>
          </Flexbox>
        }
        onOpenChange={changeOpen}
      >
        {children}
      </Popover>
    );
  },
);

CoverGenerator.displayName = 'CoverGenerator';
