import { useLexicalComposerContext } from '@lobehub/editor';
import { type FC, useLayoutEffect } from 'react';

import { InputSlotPlugin } from './InputSlotPlugin';

export const ReactInputSlotPlugin: FC = () => {
  const [editor] = useLexicalComposerContext();

  useLayoutEffect(() => {
    editor.registerPlugin(InputSlotPlugin);
  }, [editor]);

  return null;
};

ReactInputSlotPlugin.displayName = 'ReactInputSlotPlugin';
