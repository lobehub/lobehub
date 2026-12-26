import { type A2uiHost, A2uiHostProvider, HostedSurface, useA2uiHost } from '@lobehub/a2ui/react';
import {
  // oxlint-disable-next-line stylex-migration/no-emotion-styles -- the A2UI floor and card are the library's own DOM without slots
  createStaticStyles,
  cx,
  Highlighter,
  Skeleton,
} from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { memo, type ReactNode, useMemo } from 'react';

import { sx } from '@/styles/sx';

import { type MarkdownElementProps } from '../type';
import { type InlineVariant } from './inlineSurface';
import { useDrawnSurface } from './useDrawnSurface';
import { useInlineRecord } from './useInlineRecord';
import { useInlineSurface } from './useInlineSurface';

const styles = stylex.create({
  root: {
    marginBlockStart: '12px',
    marginBlockEnd: '16px',
  },
});

const cardRoots = [
  "[data-variant='a2ui']",
  '.lobe-accordion',
  '.lobe-agenda',
  '.lobe-comparison-table',
  '.lobe-dashboard-metric-strip',
  '.lobe-dashboard-stat-card',
  '.lobe-dashboard-surface',
  '.lobe-descriptions',
  '.lobe-event-card',
  '.lobe-highlighter',
  '.lobe-profile-card',
  '.lobe-progress',
  '.lobe-receipt-card',
  '.lobe-recipe-card',
  '.lobe-steps',
  '.lobe-weather-card',
].join(', ');

const flattenOutermost = `
  padding-inline: 0;
  border: none;
  border-radius: 0;
  background: none;
  box-shadow: none;
`;

const fallback = createStaticStyles(({ css, cssVar }) => ({
  root: css`
    & [data-a2ui='floor'] :is(ol, ul, li) {
      margin-inline: 0;
    }

    /* Reset @lobehub/ui Markdown typography rules that leak into inline A2UI tables */
    & [data-a2ui='floor'] :is(.lobe-table, .lobe-comparison-table) table {
      overflow: visible;
      display: table;

      width: 100%;
      max-width: none;
      margin-block: 0;
      border-radius: 0;

      text-wrap: initial;
      word-break: normal;

      box-shadow: none;
    }

    & [data-a2ui='floor'] .lobe-table table {
      border-collapse: separate;
    }

    & [data-a2ui='floor'] .lobe-comparison-table table {
      border-collapse: collapse;
    }

    & [data-a2ui='floor'] :is(.lobe-table, .lobe-comparison-table) thead {
      background: transparent;
    }

    & [data-a2ui='floor'] :is(.lobe-table, .lobe-comparison-table) tr {
      box-shadow: none;
    }

    & [data-a2ui='floor'] :is(.lobe-table, .lobe-comparison-table) :is(th, td) {
      min-width: 0;
    }

    & [data-a2ui='floor'] .lobe-table .lobe-table-cell:not(.lobe-table-selection-column) {
      padding-inline: var(--lobe-table-padding-inline);
    }

    & [data-a2ui='floor'] .lobe-comparison-table thead th {
      padding-block: 12px;
      padding-inline: 16px;
    }

    & [data-a2ui='floor'] .lobe-comparison-table th.lobe-comparison-table__option {
      padding-inline: 12px;
      text-align: center;
    }

    & [data-a2ui='floor'] .lobe-comparison-table td.lobe-comparison-table__feature {
      padding-block: 10px;
      padding-inline: 16px;
    }

    & [data-a2ui='floor'] .lobe-comparison-table td.lobe-comparison-table__cell {
      padding-block: 10px;
      padding-inline: 12px;
      text-align: center;
    }

    &:is([data-a2ui-variant='flat'], [data-a2ui-variant='card']) {
      & [data-a2ui='floor'] figure,
      &
        [data-a2ui='floor']
        :is(${cardRoots}):not(:is(${cardRoots}) *):not(
          :has(input, textarea, select, [role='combobox'])
        ),
      & [data-a2ui='floor'] > a2ui-react-card > div > div {
        ${flattenOutermost}
      }

      &
        [data-a2ui='floor']
        .lobe-dashboard-stat-card:not(:is(${cardRoots}) *)
        > .lobe-dashboard-stat-card__cell {
        padding-inline: 0;
      }
    }

    &[data-a2ui-variant='flat'] [data-a2ui='floor'] {
      padding: 0;
      border: none;
      background: none;
    }

    &[data-a2ui-variant='card'] [data-a2ui='floor'] {
      padding: 16px 20px;
      background: linear-gradient(180deg, var(--a2-card-sheen), transparent 40%), var(--a2-surface);
      box-shadow: var(--a2-card-shadow);
    }
  `,
  frame: css`
    padding: 16px 20px;
    border: 1px solid ${cssVar.colorBorderSecondary};
    border-radius: 14px;
  `,
  dots: css`
    background-image: radial-gradient(
      circle at 1px 1px,
      color-mix(in srgb, ${cssVar.colorText} 7%, transparent) 1px,
      transparent 0
    );
    background-position: -1px -1px;
    background-size: 18px 18px;
  `,
}));

const textOf = (children: ReactNode): string => {
  if (typeof children === 'string') return children;
  if (Array.isArray(children)) return children.map(textOf).join('');
  return '';
};

const InlineSkeleton = memo<{ variant: InlineVariant }>(({ variant }) =>
  variant === 'flat' ? (
    <Skeleton height={120} />
  ) : (
    <div className={cx(fallback.frame, variant === 'floor' && fallback.dots)}>
      <Skeleton height={120} />
    </div>
  ),
);

type InlineProps = { index?: number; variant?: InlineVariant };

const Render = memo<MarkdownElementProps<InlineProps>>(({ children, id, node }) => {
  const source = textOf(children).trim();
  const variant = node.properties?.variant ?? 'flat';
  const {
    actionMessage,
    surfaceId,
    writing: isGenerating,
  } = useInlineSurface(id, source, node.properties?.index ?? 0);
  const host = useA2uiHost();
  const writingHost = useMemo<A2uiHost | undefined>(
    () => (isGenerating && host ? { ...host, canAct: false } : undefined),
    [host, isGenerating],
  );
  const drawn = useDrawnSurface(source, surfaceId, isGenerating);
  const record = useInlineRecord(drawn.record, actionMessage);

  if (!source) return null;

  // The fence was replaced by this node, so a card that can't be drawn has to show its own source.
  if (drawn.fallbackSource)
    return (
      <Highlighter wrap language="json">
        {drawn.fallbackSource}
      </Highlighter>
    );

  const surface = record && <HostedSurface record={record} />;

  return (
    <div
      className={sx(styles.root, fallback.root).className}
      data-a2ui-inline=""
      data-a2ui-variant={variant}
    >
      {!surface ? (
        <InlineSkeleton variant={variant} />
      ) : writingHost ? (
        <A2uiHostProvider value={writingHost}>{surface}</A2uiHostProvider>
      ) : (
        surface
      )}
    </div>
  );
});

Render.displayName = 'LobeA2uiInline';

export default Render;
