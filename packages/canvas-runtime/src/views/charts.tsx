import {
  AreaChart,
  BarChart,
  BarList,
  CandlestickChart,
  CategoryBar,
  ChartFrame,
  DonutChart,
  FunnelChart,
  GaugeChart,
  Heatmaps,
  Legend,
  LineChart,
  RadarChart,
  SankeyChart,
  ScatterChart,
  SparkAreaChart,
  SparkBarChart,
  SparkLineChart,
  Tracker,
  TreemapChart,
  useThemeColorRange,
} from '@lobehub/charts';
import { Flexbox, useTheme } from '@lobehub/ui';
import type { ReactNode } from 'react';
import { memo } from 'react';

import type { CanvasView } from '../element';
import { formatValue, heatmapLevel } from '../format';
import { chartFormat, chartHeight, showLegend, trackerColor } from './chartProps';
import { showsDonutTotal } from './donut';
import { asArray } from './shared';

type Props = Record<string, any>;

export const CHART_CLASS = 'lobe-canvas-chart';

const usePaletteColors = (names: unknown): string[] | undefined => {
  const theme = useTheme() as unknown as Record<string, string>;
  if (!Array.isArray(names)) return;
  const colors = names.map((name) => theme[String(name)]).filter(Boolean);
  return colors.length > 0 ? colors : undefined;
};

const heading = (props: Props) => ({ subtitle: props.subtitle, title: props.title });

const seriesChartProps = (props: Props) => {
  const categories = asArray(props.categories);
  return {
    ...chartFormat(props),
    ...heading(props),
    categories,
    className: CHART_CLASS,
    data: asArray(props.data),
    height: chartHeight(props),
    index: props.index,
    showLegend: showLegend(props, categories.length),
    variant: 'a2ui' as const,
  };
};

export const Framed = ({ children, props }: { children: ReactNode; props: Props }) => (
  <ChartFrame className={CHART_CLASS} subtitle={props.subtitle} title={props.title}>
    {children}
  </ChartFrame>
);

const Area = memo<{ props: Props }>(({ props }) => (
  <AreaChart
    {...seriesChartProps(props)}
    colors={usePaletteColors(props.colors)}
    stack={props.stack}
  />
));

const Bar = memo<{ props: Props }>(({ props }) => (
  <BarChart
    {...seriesChartProps(props)}
    colors={usePaletteColors(props.colors)}
    layout={props.layout === 'horizontal' ? 'vertical' : 'horizontal'}
    stack={props.stack}
  />
));

const Line = memo<{ props: Props }>(({ props }) => (
  <LineChart {...seriesChartProps(props)} colors={usePaletteColors(props.colors)} />
));

const Radar = memo<{ props: Props }>(({ props }) => (
  <RadarChart {...seriesChartProps(props)} colors={usePaletteColors(props.colors)} />
));

const Scatter = memo<{ props: Props }>(({ props }) => {
  const data = asArray(props.data);
  const groups = props.category ? new Set(data.map((row) => row[props.category])).size : 1;
  return (
    <ScatterChart
      {...heading(props)}
      category={props.category}
      className={CHART_CLASS}
      colors={usePaletteColors(props.colors)}
      data={data}
      height={chartHeight(props)}
      showLegend={showLegend(props, groups)}
      size={props.size}
      variant={'a2ui'}
      x={props.x}
      y={props.y}
    />
  );
});

const Donut = memo<{ props: Props }>(({ props }) => (
  <DonutChart
    {...chartFormat(props)}
    {...heading(props)}
    category={props.category}
    className={CHART_CLASS}
    colors={usePaletteColors(props.colors)}
    data={asArray(props.data)}
    donut={props.variant !== 'pie'}
    index={props.index}
    showLabel={showsDonutTotal(props)}
    variant={'a2ui'}
  />
));

const Spark = memo<{ props: Props }>(({ props }) => {
  const common = {
    categories: asArray(props.categories),
    colors: usePaletteColors(props.colors),
    data: asArray(props.data),
    index: props.index,
  };
  if (props.kind === 'bar') return <SparkBarChart {...common} />;
  if (props.kind === 'line') return <SparkLineChart {...common} />;
  return <SparkAreaChart {...common} />;
});

const TrackerView = memo<{ props: Props }>(({ props }) => {
  const theme = useTheme() as unknown as Record<string, string>;
  const data = asArray(props.data).map((item: Props, index) => ({
    color: trackerColor(item.color, theme),
    key: String(index),
    tooltip: item.tooltip,
  }));
  return (
    <Framed props={props}>
      <Tracker data={data} />
    </Framed>
  );
});

const Heatmap = memo<{ props: Props }>(({ props }) => {
  const rows = asArray(props.data) as Props[];
  const max = Math.max(0, ...rows.map((row) => Number(row.count) || 0));
  const data = rows.map((row) => ({
    count: Number(row.count) || 0,
    date: String(row.date),
    level: typeof row.level === 'number' ? row.level : heatmapLevel(Number(row.count) || 0, max),
  }));
  return (
    <Framed props={props}>
      <Heatmaps data={data} />
    </Framed>
  );
});

const CategoryBarView = memo<{ props: Props }>(({ props }) => {
  const range = useThemeColorRange();
  const colors = usePaletteColors(props.colors) ?? range;
  const data = asArray(props.data);
  return (
    <Flexbox gap={8}>
      <CategoryBar colors={colors} values={data.map((item) => Number(item.value) || 0)} />
      <Legend categories={data.map((item) => String(item.name ?? ''))} colors={colors} />
    </Flexbox>
  );
});

const Treemap = memo<{ props: Props }>(({ props }) => (
  <TreemapChart
    {...chartFormat(props)}
    {...heading(props)}
    className={CHART_CLASS}
    colors={usePaletteColors(props.colors)}
    data={asArray(props.data)}
    height={chartHeight(props)}
    variant={'a2ui'}
  />
));

const Sankey = memo<{ props: Props }>(({ props }) => (
  <SankeyChart
    {...chartFormat(props)}
    {...heading(props)}
    className={CHART_CLASS}
    colors={usePaletteColors(props.colors)}
    data={asArray(props.links)}
    height={chartHeight(props)}
    variant={'a2ui'}
  />
));

export const chartViews: Record<string, CanvasView> = {
  'lobe-area-chart': ({ props }) => <Area props={props} />,
  'lobe-bar-chart': ({ props }) => <Bar props={props} />,
  'lobe-candlestick-chart': ({ props }) => (
    <CandlestickChart
      {...heading(props)}
      className={CHART_CLASS}
      data={asArray(props.data)}
      height={chartHeight(props)}
      unit={props.unit}
      variant={'a2ui'}
    />
  ),
  'lobe-category-bar': ({ props }) => <CategoryBarView props={props} />,
  'lobe-gauge': ({ props }) => (
    <GaugeChart
      {...chartFormat(props)}
      className={CHART_CLASS}
      label={props.label}
      max={props.max}
      min={props.min}
      title={props.title}
      value={props.value ?? 0}
      variant={'a2ui'}
    />
  ),
  'lobe-sankey-chart': ({ props }) => <Sankey props={props} />,
  'lobe-treemap': ({ props }) => <Treemap props={props} />,
  'lobe-bar-list': ({ props }) => (
    <Framed props={props}>
      <BarList
        data={asArray(props.data)}
        valueFormatter={(value: number) => formatValue(value, props['value-format'], props.unit)}
      />
    </Framed>
  ),
  'lobe-donut-chart': ({ props }) => <Donut props={props} />,
  'lobe-funnel-chart': ({ props }) => (
    <Framed props={props}>
      <FunnelChart data={asArray(props.data)} />
    </Framed>
  ),
  'lobe-heatmap': ({ props }) => <Heatmap props={props} />,
  'lobe-line-chart': ({ props }) => <Line props={props} />,
  'lobe-radar-chart': ({ props }) => <Radar props={props} />,
  'lobe-scatter-chart': ({ props }) => <Scatter props={props} />,
  'lobe-spark-chart': ({ props }) => <Spark props={props} />,
  'lobe-tracker': ({ props }) => <TrackerView props={props} />,
};
