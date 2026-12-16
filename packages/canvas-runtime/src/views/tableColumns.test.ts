import type { ReactElement } from 'react';
import { describe, expect, it } from 'vitest';

import { isShortText, textColumns, toTableColumns } from './tableColumns';

describe('textColumns', () => {
  it('counts CJK and full-width characters as two columns', () => {
    expect(textColumns('王五')).toBe(4);
    expect(textColumns('2026-10-05')).toBe(10);
    expect(textColumns('第 3 天')).toBe(7);
    expect(textColumns('（2 小时）')).toBe(10);
  });
});

describe('isShortText', () => {
  it('treats labels up to six CJK characters as short', () => {
    expect(isShortText('多人实时协作')).toBe(true);
    expect(isShortText('团队工作区：文档 + 数据库')).toBe(false);
  });
});

describe('toTableColumns', () => {
  const columns = toTableColumns(
    [
      { key: 'dim', title: '维度' },
      { key: 'note', title: '说明' },
    ],
    [
      { dim: '产品定位', note: '团队工作区：文档 + 数据库 + 任务 + AI，适合需要协作的团队' },
      { dim: '多人实时协作', note: '原生' },
    ],
  );
  const [label, note] = columns;

  it('keeps a column of short CJK labels on one line', () => {
    expect(label.onCell?.()).toEqual({ style: { whiteSpace: 'nowrap' } });
    expect(label.onHeaderCell?.()).toEqual({ style: { whiteSpace: 'nowrap' } });
    expect(label.minWidth).toBeUndefined();
  });

  it('lets a column with long text wrap, but not below a readable width', () => {
    expect(note.onCell).toBeUndefined();
    expect(note.minWidth).toBeGreaterThanOrEqual(120);
  });
});

describe('toTableColumns formats', () => {
  const rows = [
    { due: '2026-10-01', name: 'b', score: 10, status: 'Done' },
    { due: '2026-09-03', name: 'a', score: 9, status: 'pending' },
  ];
  const columns = toTableColumns(
    [
      { key: 'name', title: 'Name' },
      { format: 'number', key: 'score', title: 'Score' },
      { format: 'badge', key: 'status', title: 'Status' },
      { format: 'date', key: 'due', title: 'Due' },
    ],
    rows,
    'en-US',
  );

  it('colors status words by tone', () => {
    const tones = ['Done', 'In progress', 'FAILED', 'new', 'Mystery'].map(
      (word) => (columns[2].render(word) as ReactElement<{ color: string }>).props.color,
    );
    expect(tones).toEqual(['success', 'warning', 'error', 'info', 'purple']);
    expect(columns[2].render('')).toBeNull();
  });

  it('formats ISO dates and leaves other text alone', () => {
    expect(columns[3].render('2026-10-01')).toBe('Oct 1, 2026');
    expect(columns[3].render('next week')).toBe('next week');
  });

  it('right-aligns numeric formats unless the column says otherwise', () => {
    expect(columns.map((column) => column.align)).toEqual([
      undefined,
      'right',
      undefined,
      undefined,
    ]);
  });

  it('sorts numbers by value and text alphabetically', () => {
    expect(columns[1].sorter(rows[0], rows[1])).toBeGreaterThan(0);
    expect(columns[0].sorter(rows[0], rows[1])).toBeGreaterThan(0);
    expect(columns[0].sorter(rows[1], rows[0])).toBeLessThan(0);
  });
});
