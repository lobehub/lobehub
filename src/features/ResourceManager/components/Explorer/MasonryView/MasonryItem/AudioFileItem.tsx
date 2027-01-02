import {
  // oxlint-disable-next-line stylex-migration/no-emotion-styles -- the audio controls panel is a UA shadow part StyleX has no pseudo-element key for; the cover gradient must stay unfolded by lightningcss
  createStaticStyles,
  Flexbox,
  Icon,
  stopPropagation,
} from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { AudioLinesIcon } from 'lucide-react';
import { memo } from 'react';

import { ICON_DISPLAY_SIZE } from '@/const/iconSize';
import { densityTokens } from '@/styles/density.stylex';
import { sx } from '@/styles/sx';
import { formatSize } from '@/utils/format';

const styles = stylex.create({
  cover: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: '100%',
    paddingBlock: '28px',
    color: cssVar.colorTextSecondary,
  },
  info: {
    padding: densityTokens['--lobe-density-content-gap'],
  },
  meta: {
    fontSize: '12px',
    color: cssVar.colorTextQuaternary,
  },
  name: {
    overflow: 'hidden',
    fontSize: '13px',
    fontWeight: cssVar.fontWeightStrong,
    color: cssVar.colorText,
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  player: {
    width: '100%',
    height: '32px',
  },
});

const fallback = createStaticStyles(({ css, cssVar }) => ({
  // lightningcss folds the constant color-mix stops and 0% offsets in StyleX output,
  // which changes the computed background-image; keep the original layered shorthand.
  cover: css`
    /* subtle top highlight keeps the fill from reading flat */
    background:
      radial-gradient(
        140% 100% at 50% 0%,
        color-mix(in srgb, #fff 8%, transparent) 0%,
        transparent 60%
      ),
      ${cssVar.colorFillQuaternary};
  `,
  player: css`
    &::-webkit-media-controls-panel {
      background: ${cssVar.colorFillQuaternary};
    }
  `,
}));

interface AudioFileItemProps {
  isInView: boolean;
  name: string;
  size: number;
  url?: string;
}

/** Masonry card for audio files: type cover plus an inline playable control. */
const AudioFileItem = memo<AudioFileItemProps>(({ isInView, name, size, url }) => (
  <>
    <div {...sx(styles.cover, fallback.cover)}>
      <Icon icon={AudioLinesIcon} size={ICON_DISPLAY_SIZE.md} />
    </div>
    <Flexbox className={stylex.props(styles.info).className} gap={8}>
      <span {...stylex.props(styles.name)}>{name}</span>
      <span {...stylex.props(styles.meta)}>{formatSize(size)}</span>
      {isInView && url && (
        // controls stay interactive without triggering the card's open action
        <audio
          controls
          {...sx(styles.player, fallback.player)}
          preload={'metadata'}
          src={url}
          onClick={stopPropagation}
          onPointerDown={stopPropagation}
        />
      )}
    </Flexbox>
  </>
));

AudioFileItem.displayName = 'AudioFileItem';

export default AudioFileItem;
