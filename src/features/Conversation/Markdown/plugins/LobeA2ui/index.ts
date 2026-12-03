import { type MarkdownElement } from '../type';
import { LOBE_A2UI_TAG, remarkA2uiFence } from './remarkA2uiFence';
import Component from './Render';

const LobeA2uiElement: MarkdownElement = {
  Component,
  remarkPlugin: remarkA2uiFence,
  scope: 'assistant',
  tag: LOBE_A2UI_TAG,
};

export default LobeA2uiElement;
