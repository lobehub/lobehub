import {
  ReactCodemirrorPlugin,
  ReactCodePlugin,
  ReactHRPlugin,
  ReactLinkHighlightPlugin,
  ReactListPlugin,
  ReactMathPlugin,
  ReactMentionPlugin,
  ReactVirtualBlockPlugin,
  useLexicalEditor,
} from '@lobehub/editor';
import { Editor } from '@lobehub/editor/react';
import { IS_APPLE, IS_CHROME } from 'lexical';

import { ReactActionTagPlugin } from './ActionTag';
import { registerEmptyInputSelection } from './emptyInputSelection';
import { ReactImageRefTagPlugin } from './ImageRefTag';
import { ReactInputSlotPlugin } from './InputSlot/ReactInputSlotPlugin';
import { ReactLocalFileTagPlugin } from './LocalFileTag';
import { ReactLineFeedPlugin } from './ReactLineFeedPlugin';
import { ReactReferArtboardPlugin } from './ReferArtboard';
import { ReactReferDocumentPlugin } from './ReferDocument';
import { ReactReferTopicPlugin } from './ReferTopic';

type EditorPlugins = NonNullable<Parameters<typeof Editor>[0]['plugins']>;

const EmptyInputSelectionPlugin = () => {
  useLexicalEditor(registerEmptyInputSelection);
  return null;
};

interface CreateChatInputRichPluginsOptions {
  /**
   * Slots of a prompt template. For message editors only: their documents are saved through
   * `storeInputSlots`, while a page or an agent profile would save the slot node itself.
   */
  inputSlots?: boolean;
  linkPlugin?: EditorPlugins[number] | false;
  mathPlugin?: EditorPlugins[number] | false;
}

export const CHAT_INPUT_EMBED_PLUGINS: EditorPlugins = [
  ReactActionTagPlugin,
  ReactReferTopicPlugin,
  ReactReferDocumentPlugin,
  ReactReferArtboardPlugin,
  ReactLocalFileTagPlugin,
  ReactImageRefTagPlugin,
  ReactMentionPlugin,
];

/**
 * Chat messages are full of shell variables and prices (`$HOME … $PATH`,
 * `$5 and $10`), so typing or pasting a pair of single dollars must stay
 * plain text instead of becoming an inline formula. Block `$$` math and
 * formula nodes already stored in a message still render, matching the page
 * and task editors.
 */
export const CHAT_INPUT_MATH_PLUGIN_PROPS = { enableInlineMath: false } as const;

export const createChatInputRichPlugins = ({
  inputSlots = false,
  linkPlugin = ReactLinkHighlightPlugin,
  mathPlugin = Editor.withProps(ReactMathPlugin, CHAT_INPUT_MATH_PLUGIN_PROPS),
}: CreateChatInputRichPluginsOptions = {}): EditorPlugins => [
  ReactListPlugin,
  ReactCodePlugin,
  ReactCodemirrorPlugin,
  ReactHRPlugin,
  ...(linkPlugin ? [linkPlugin] : []),
  ReactVirtualBlockPlugin,
  ...(mathPlugin ? [mathPlugin] : []),
  ...CHAT_INPUT_EMBED_PLUGINS,
  // Slots mark a message editor, the only kind that may rewrite what it loads.
  Editor.withProps(ReactLineFeedPlugin, { mendLoadedDocument: inputSlots }),
  ...(inputSlots ? [ReactInputSlotPlugin] : []),
  ...(IS_APPLE && IS_CHROME ? [EmptyInputSelectionPlugin] : []),
];
