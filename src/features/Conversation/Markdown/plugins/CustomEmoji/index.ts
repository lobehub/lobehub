import { type FC } from 'react';

import { CUSTOM_EMOJI_TAG, remarkCustomEmoji } from '@/features/CustomEmoji';

import { type MarkdownElement, type MarkdownElementProps } from '../type';
import Render from './Render';

const CustomEmojiElement: MarkdownElement = {
  Component: Render as FC<MarkdownElementProps>,
  remarkPlugin: remarkCustomEmoji,
  scope: 'all',
  tag: CUSTOM_EMOJI_TAG,
};

export default CustomEmojiElement;
