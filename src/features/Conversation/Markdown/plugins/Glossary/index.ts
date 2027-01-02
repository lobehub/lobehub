import type { FC } from 'react';

import { GlossaryLinkElement } from '@/features/GlossaryPreview';

import type { MarkdownElement, MarkdownElementProps } from '../type';

const GlossaryElement: MarkdownElement = {
  Component: GlossaryLinkElement.Component as FC<MarkdownElementProps>,
  remarkPlugin: GlossaryLinkElement.remarkPlugin,
  scope: 'all',
  tag: GlossaryLinkElement.tag,
};

export default GlossaryElement;
