import { GlossaryLinkElement } from '@/features/GlossaryPreview';

import type { MarkdownElement } from '../type';
import Render from './Render';

const GlossaryElement: MarkdownElement = {
  Component: Render,
  remarkPlugin: GlossaryLinkElement.remarkPlugin,
  scope: 'all',
  tag: GlossaryLinkElement.tag,
};

export default GlossaryElement;
