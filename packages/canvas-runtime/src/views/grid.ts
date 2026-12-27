export interface GridLayout {
  columns: number;
  maxItemWidth?: number;
}

const DEFAULT_COLUMNS = 3;

const clampColumns = (value: number) => Math.max(1, Math.min(4, Math.round(value)));

export const gridLayout = (props: Record<string, unknown>): GridLayout => {
  const requested =
    props.columns === undefined ? (props.rows as number | undefined) : Number(props.columns);
  const columns =
    typeof requested === 'number' && Number.isFinite(requested)
      ? clampColumns(requested)
      : DEFAULT_COLUMNS;
  const maxItemWidth = props['max-item-width'];
  return typeof maxItemWidth === 'number' ? { columns, maxItemWidth } : { columns };
};

export const gridTemplate = ({ columns, maxItemWidth }: GridLayout, gap: number | string) => {
  if (maxItemWidth === undefined) return;
  const gapCss = typeof gap === 'number' ? `${gap}px` : gap;
  return `repeat(auto-fill, minmax(max(min(${maxItemWidth}px, 100%), calc((100% - ${columns - 1} * ${gapCss}) / ${columns})), 1fr))`;
};
