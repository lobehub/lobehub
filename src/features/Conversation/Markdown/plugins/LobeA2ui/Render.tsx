import type { A2uiSurfaceRecord } from '@lobehub/a2ui';
import { HostedSurface } from '@lobehub/a2ui/react';
import {
  // oxlint-disable-next-line stylex-migration/no-emotion-styles -- the A2UI floor and card are the library's own DOM without slots
  createStaticStyles,
  Skeleton,
} from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { memo, type ReactNode, useEffect, useState } from 'react';

import { useChatStore } from '@/store/chat';
import { messageStateSelectors } from '@/store/chat/selectors';
import { sx } from '@/styles/sx';

import { type MarkdownElementProps } from '../type';
import { parseInlineSurface, readStreamingSurface } from './inlineSurface';

const styles = stylex.create({
  root: {
    marginBlockStart: '12px',
    marginBlockEnd: '16px',
  },
});

const fallback = createStaticStyles(({ css }) => ({
  root: css`
    & [data-a2ui='floor'] {
      padding: 0;
      border: none;
      background: none;
    }

    & [data-a2ui='floor'] :is(ol, ul, li) {
      margin-inline: 0;
    }

    & [data-a2ui='floor'] figure,
    & [data-a2ui='floor'] [data-variant='a2ui']:not([data-variant='a2ui'] *) {
      padding-inline: 0;
      border: none;
      border-radius: 0;
      background: none;
      box-shadow: none;
    }

    & [data-a2ui='floor'] > a2ui-react-card > div > div {
      padding-inline: 0;
      border: none;
      border-radius: 0;
      background: none;
      box-shadow: none;
    }
  `,
}));

type Drawn = { errors: string[]; ok: false } | { ok: true; record: A2uiSurfaceRecord };

const textOf = (children: ReactNode): string => {
  if (typeof children === 'string') return children;
  if (Array.isArray(children)) return children.map(textOf).join('');
  return '';
};

const loadValidator = () =>
  import('@lobehub/a2ui/validate').then((module) => module.validateSurface);

const Render = memo<MarkdownElementProps>(({ children, id, node }) => {
  const source = textOf(children).trim();
  const isGenerating = useChatStore(messageStateSelectors.isMessageGenerating(id));
  const offset = (node as { position?: { start?: { offset?: number } } }).position?.start?.offset;
  const surfaceId = `inline_${id}_${offset ?? 0}`;
  const [drawn, setDrawn] = useState<Drawn>();

  useEffect(() => {
    let cancelled = false;
    loadValidator().then((validateSurface) => {
      if (cancelled) return;
      if (isGenerating) {
        for (const operations of readStreamingSurface(source, surfaceId)) {
          const result = validateSurface(operations);
          if (result.ok) return setDrawn(result);
        }
        return;
      }
      const operations = parseInlineSurface(source, { lenient: true, surfaceId });
      setDrawn(operations ? validateSurface(operations) : { errors: [], ok: false });
    });
    return () => {
      cancelled = true;
    };
  }, [source, isGenerating, surfaceId]);

  if (drawn && !drawn.ok) return null;

  return (
    <div className={sx(styles.root, fallback.root).className} data-a2ui-inline="">
      {drawn?.ok ? <HostedSurface record={drawn.record} /> : <Skeleton height={120} />}
    </div>
  );
});

Render.displayName = 'LobeA2uiInline';

export default Render;
