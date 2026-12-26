import * as stylex from '@stylexjs/stylex';
import { memo } from 'react';

import { useCustomEmoji } from './useCustomEmoji';

const styles = stylex.create({
  // Inline in text it sits on the line like a glyph, a little larger than the text.
  inline: {
    display: 'inline-block',
    width: 'auto',
    height: '1.375em',
    maxWidth: '4em',
    verticalAlign: '-0.3em',
    objectFit: 'contain',
  },
  // A line of only custom emojis shows them large, still on the line.
  large: {
    display: 'inline-block',
    width: 'auto',
    height: 48,
    maxWidth: 144,
    verticalAlign: 'middle',
    objectFit: 'contain',
  },
  // One alone in its paragraph stands as a sticker of its own.
  single: {
    display: 'inline-block',
    width: 'auto',
    height: 96,
    maxWidth: 'min(288px, 100%)',
    verticalAlign: 'middle',
    objectFit: 'contain',
  },
});

export type CustomEmojiSize = 'inline' | 'large' | 'single';

interface CustomEmojiImageProps {
  /** Absent while a streaming reply is still writing the token. */
  id?: string;
  name: string;
  size?: CustomEmojiSize;
}

/** A custom emoji by id. Without an image to show (see `useCustomEmoji`) it reads as `:name:`. */
const CustomEmojiImage = memo<CustomEmojiImageProps>(({ id, name, size = 'inline' }) => {
  const { image, name: savedName, onError } = useCustomEmoji(id);
  const label = `:${savedName ?? name}:`;

  // The span keeps the image out of Markdown's `p > img` picture style (margins, a border ring).
  return (
    <span>
      {image ? (
        <img
          alt={label}
          draggable={false}
          src={image}
          title={label}
          {...stylex.props(styles[size])}
          onError={onError}
        />
      ) : (
        label
      )}
    </span>
  );
});

CustomEmojiImage.displayName = 'CustomEmojiImage';

export default CustomEmojiImage;
