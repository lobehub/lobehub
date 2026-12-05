import { Tag } from '@lobehub/ui';
import { createElement } from 'react';

import { formatValue } from '../format';

const WIDE_RANGES: [number, number][] = [
  [0x11_00, 0x11_5f],
  [0x2e_80, 0xa4_cf],
  [0xac_00, 0xd7_a3],
  [0xf9_00, 0xfa_ff],
  [0xfe_30, 0xfe_4f],
  [0xff_00, 0xff_60],
  [0xff_e0, 0xff_e6],
];

const isWideChar = (code: number) => WIDE_RANGES.some(([from, to]) => code >= from && code <= to);

export const textColumns = (text: string) => {
  let width = 0;
  for (const char of text) width += isWideChar(char.codePointAt(0)!) ? 2 : 1;
  return width;
};

// CJK can break between any two characters, so an auto-layout table squeezes a column of
// short labels down to one character per line. Text up to this width stays on one line.
const SHORT_TEXT_COLUMNS = 12;
const WRAPPING_COLUMN_MIN_WIDTH = 140;
const NO_WRAP = { style: { whiteSpace: 'nowrap' } } as const;

export const isShortText = (text: string) => textColumns(text) <= SHORT_TEXT_COLUMNS;

export interface CanvasTableColumn {
  align?: 'left' | 'right';
  format?: string;
  key: string;
  title?: string;
}

const STATUS_TONE: [RegExp, string][] = [
  [
    /^(active|paid|done|complete|completed|approved|live|healthy|online|shipped|delivered|resolved|success|passed|on track)$/i,
    'success',
  ],
  [
    /^(pending|trial|review|in review|in progress|waiting|draft|scheduled|queued|at risk|degraded|warning|paused)$/i,
    'warning',
  ],
  [
    /^(overdue|failed|failing|blocked|cancelled|canceled|declined|error|offline|down|churned|rejected|critical|late)$/i,
    'error',
  ],
  [/^(new|info|beta|open|planned)$/i, 'info'],
];

const badgeTone = (word: string) =>
  STATUS_TONE.find(([pattern]) => pattern.test(word.trim()))?.[1] ?? 'purple';

const NUMERIC_FORMATS = new Set(['number', 'compact', 'percent', 'currency']);
const ISO_DATE = /^\d{4}-\d{2}-\d{2}/;

const cellText = (value: unknown, format: string | undefined, locale?: string) => {
  if (format === 'date' && typeof value === 'string' && ISO_DATE.test(value)) {
    const date = new Date(value.length === 10 ? `${value}T00:00:00` : value);
    if (!Number.isNaN(date.getTime()))
      return new Intl.DateTimeFormat(locale, {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
      }).format(date);
  }
  return formatValue(value, format);
};

const compare = (a: unknown, b: unknown) =>
  typeof a === 'number' && typeof b === 'number'
    ? a - b
    : String(a ?? '').localeCompare(String(b ?? ''));

export const toTableColumns = (
  columns: CanvasTableColumn[],
  rows: Record<string, unknown>[],
  locale?: string,
) =>
  columns.map((column) => {
    const text = (value: unknown) => cellText(value, column.format, locale);
    const render =
      column.format === 'badge'
        ? (value: unknown) => {
            const word = text(value);
            return word
              ? createElement(
                  Tag,
                  { color: badgeTone(word), shape: 'round', size: 'small', variant: 'a2ui' },
                  word,
                )
              : null;
          }
        : text;
    const cellsFit = rows.every((row) => isShortText(text(row[column.key])));
    return {
      align:
        column.align ?? (column.format && NUMERIC_FORMATS.has(column.format) ? 'right' : undefined),
      dataIndex: column.key,
      key: column.key,
      minWidth: cellsFit ? undefined : WRAPPING_COLUMN_MIN_WIDTH,
      onCell: cellsFit ? () => NO_WRAP : undefined,
      onHeaderCell: isShortText(String(column.title ?? '')) ? () => NO_WRAP : undefined,
      render,
      sorter: (a: Record<string, unknown>, b: Record<string, unknown>) =>
        compare(a[column.key], b[column.key]),
      title: column.title,
    };
  });
