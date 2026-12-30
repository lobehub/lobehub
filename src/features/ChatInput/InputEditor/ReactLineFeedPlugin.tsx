import { useLexicalComposerContext } from '@lobehub/editor';
import { type FC, useLayoutEffect } from 'react';

import { LineFeedPlugin, type LineFeedPluginOptions } from './LineFeedPlugin';

export const ReactLineFeedPlugin: FC<LineFeedPluginOptions> = ({ mendLoadedDocument }) => {
  const [editor] = useLexicalComposerContext();

  useLayoutEffect(() => {
    editor.registerPlugin(LineFeedPlugin, { mendLoadedDocument });
  }, [editor, mendLoadedDocument]);

  return null;
};

ReactLineFeedPlugin.displayName = 'ReactLineFeedPlugin';
