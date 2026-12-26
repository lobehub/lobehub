import { memo, useEffect, useState } from 'react';

import { loadCanvasAddon } from '../addons/load';
import type { CanvasView } from '../element';

const MathView = memo<{ block: boolean; tex: string }>(({ block, tex }) => {
  const [html, setHtml] = useState<string>();

  useEffect(() => {
    let live = true;
    setHtml(undefined);
    loadCanvasAddon('math')
      .then((addon) => {
        if (live) setHtml(addon.render(tex, block));
      })
      .catch((error) => console.error('[lobe-canvas] math rendering failed', error));
    return () => {
      live = false;
    };
  }, [tex, block]);

  const Tag = block ? 'div' : 'span';
  return html ? (
    <Tag
      dangerouslySetInnerHTML={{ __html: html }}
      data-lobe-canvas-math={block ? 'block' : 'inline'}
    />
  ) : (
    <Tag data-lobe-canvas-math={block ? 'block' : 'inline'}>
      <code>{tex}</code>
    </Tag>
  );
});

MathView.displayName = 'CanvasMath';

export const mathViews: Record<string, CanvasView> = {
  'lobe-math': ({ props, text }) => <MathView block={Boolean(props.block)} tex={text.trim()} />,
};
