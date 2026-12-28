import { memo } from 'react';

import CustomEmojiImage from './CustomEmojiImage';
import { splitCustomEmoji } from './token';

/** Plain text with its custom emojis inline, for message text shown without Markdown. */
const CustomEmojiText = memo<{ children: string }>(({ children }) =>
  splitCustomEmoji(children).map((part, index) =>
    typeof part === 'string' ? part : <CustomEmojiImage key={index} {...part} />,
  ),
);

CustomEmojiText.displayName = 'CustomEmojiText';

export default CustomEmojiText;
