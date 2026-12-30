import { CREDENTIAL_TAG } from '@lobechat/const';

import { createRemarkSelfClosingTagPlugin } from '../remarkPlugins/createRemarkSelfClosingTagPlugin';
import { type MarkdownElement } from '../type';
import Render from './Render';

const Credential: MarkdownElement = {
  Component: Render,
  remarkPlugin: createRemarkSelfClosingTagPlugin(CREDENTIAL_TAG),
  scope: 'user',
  tag: CREDENTIAL_TAG,
};

export default Credential;
