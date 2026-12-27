import { formatValue } from '../format';

type Props = Record<string, any>;
type NumberFormat = 'number' | 'compact' | 'currency' | 'percent';

export const chartHeight = (props: Props): number => props.height ?? 240;

export const showLegend = (props: Props, series: number): boolean =>
  props['show-legend'] ?? series >= 2;

export const chartFormat = (
  props: Props,
): { format?: NumberFormat; unit?: string; valueFormatter?: (value: number) => string } => {
  const format = props['value-format'] as NumberFormat | undefined;
  if (format === 'percent')
    return { valueFormatter: (value: number) => formatValue(value, 'percent', props.unit) };
  return { format, unit: props.unit };
};

const TRACKER_TOKENS: Record<string, string> = {
  bad: 'colorError',
  good: 'colorSuccess',
  neutral: 'colorFillSecondary',
  warn: 'colorWarning',
};

export const trackerColor = (color: unknown, theme: Record<string, string>): string | undefined => {
  if (typeof color !== 'string') return undefined;
  const token = TRACKER_TOKENS[color];
  return (token ? theme[token] : theme[color]) ?? color;
};
