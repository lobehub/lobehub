'use client';

import type { IEditor } from '@lobehub/editor';
import { ReactEditor, ReactMarkdownPlugin, ReactVirtualizedPlainText } from '@lobehub/editor';
import { type Editor, type EditorProps, useEditorContent } from '@lobehub/editor/react';
import type { ComponentType, CSSProperties, RefObject } from 'react';
import { createElement, useMemo } from 'react';

type EditorPlugins = NonNullable<Parameters<typeof Editor>[0]['plugins']>;

interface VirtualizedEditorProps {
  className?: string;
  editable: boolean;
  editor: IEditor;
  plugins: EditorPlugins;
  scrollContainer?: RefObject<HTMLElement | null> | null;
  style?: CSSProperties;
  variant?: EditorProps['variant'];
}

/**
 * `<Editor type="text">` with the virtualized surface in place of ReactPlainText: the
 * same plugins under the same ReactEditor, and only the blocks near the viewport
 * mounted. The body loads into the document editor through the usual onInit path.
 */
const VirtualizedEditor = ({
  className,
  editable,
  editor,
  plugins,
  scrollContainer,
  style,
  variant,
}: VirtualizedEditorProps) => {
  const { config } = useEditorContent();
  // Plugins are keyed by position, like `<Editor>` does: a new element per render
  // would remount every plugin.
  const elements = useMemo(
    () =>
      [ReactMarkdownPlugin, ...plugins].map((plugin, index) =>
        typeof plugin === 'function'
          ? createElement(plugin as unknown as ComponentType, { key: index })
          : createElement(plugin[0], { key: index, ...plugin[1] }),
      ),
    [plugins],
  );

  return (
    <ReactEditor config={config} editor={editor}>
      {elements}
      <ReactVirtualizedPlainText
        className={className}
        editable={editable}
        scrollContainer={scrollContainer ?? undefined}
        style={style}
        variant={variant}
      />
    </ReactEditor>
  );
};

export default VirtualizedEditor;
