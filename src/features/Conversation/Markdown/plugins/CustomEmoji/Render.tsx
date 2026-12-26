'use client';

import { memo } from 'react';

import { CustomEmojiImage, type CustomEmojiSize } from '@/features/CustomEmoji';

import { type MarkdownElementProps } from '../type';

interface CustomEmojiProperties {
  emojiId?: string;
  name: string;
  size?: CustomEmojiSize;
}

const Render = memo<MarkdownElementProps<CustomEmojiProperties>>(({ node }) => {
  const { emojiId, name, size } = node.properties;

  return <CustomEmojiImage id={emojiId} name={name} size={size} />;
});

Render.displayName = 'CustomEmojiRender';

export default Render;
