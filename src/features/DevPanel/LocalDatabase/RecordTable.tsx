'use client';

import { Button, Input } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { RefreshCw } from 'lucide-react';

import { devDockPanelStyles } from '@/features/DevDock/panelStyles';
import { sx } from '@/styles/sx';

import { inspectorStyles as styles } from '../inspectorStyles';
import {
  formatLocalDatabaseCellValue,
  type LocalDatabaseColumn,
  type LocalDatabaseTableRow,
  MAX_RENDERED_ROWS,
} from './model';

interface RecordTableProps {
  columns: LocalDatabaseColumn[];
  isLoading: boolean;
  matchingCount: number;
  onRefresh: () => void;
  onRowSearchChange: (value: string) => void;
  onSelect: (key: string) => void;
  rows: LocalDatabaseTableRow[];
  rowSearch: string;
  selectedKey: string | null;
  title: string;
  totalCount: number;
}

const columnWidth = ({ label }: LocalDatabaseColumn): number => {
  if (label === 'key') return 260;
  if (label === 'resource' || label === 'id' || label === 'query') return 200;
  if (label === 'scope') return 160;
  if (label === 'version') return 80;
  if (label === 'updatedAt') return 200;
  return 240;
};

const RecordTable = ({
  columns,
  isLoading,
  matchingCount,
  onRefresh,
  onRowSearchChange,
  onSelect,
  rowSearch,
  rows,
  selectedKey,
  title,
  totalCount,
}: RecordTableProps) => {
  const tableWidth = columns.reduce((total, column) => total + columnWidth(column), 0);
  const rowRange = matchingCount === 0 ? '0 rows' : `1–${rows.length} of ${matchingCount} rows`;

  return (
    <main {...stylex.props(styles.tablePane)}>
      <div {...stylex.props(devDockPanelStyles.toolbar)}>
        <span {...stylex.props(styles.tableName)} title={title}>
          {title}
        </span>
        <Input
          allowClear
          className={stylex.props(styles.toolbarSearch).className}
          placeholder={'Search keys…'}
          size={'small'}
          style={{ flex: 1 }}
          value={rowSearch}
          onChange={(event) => onRowSearchChange(event.target.value)}
        />
        <span {...stylex.props(styles.toolbarMeta)}>{totalCount} rows</span>
        <span {...stylex.props(styles.toolbarMeta)}>read-only</span>
        <Button
          icon={RefreshCw}
          loading={isLoading}
          size={'small'}
          variant={'ghost'}
          onClick={onRefresh}
        >
          Refresh
        </Button>
      </div>
      <div {...stylex.props(styles.tableScroll)}>
        <table {...sx(styles.table, { minWidth: '100%', width: Math.max(tableWidth, 640) })}>
          <colgroup>
            {columns.map((column) => (
              <col key={column.id} style={{ width: columnWidth(column) }} />
            ))}
          </colgroup>
          <thead>
            <tr>
              {columns.map((column) => (
                <th
                  key={column.id}
                  scope={'col'}
                  title={column.label}
                  {...stylex.props(styles.tableCell, styles.tableHeadCell)}
                >
                  {column.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const active = row.key === selectedKey;

              return (
                <tr
                  aria-label={row.key}
                  aria-selected={active}
                  {...stylex.props(styles.tableRow, active && styles.rowActive)}
                  key={row.key}
                  tabIndex={0}
                  onClick={() => onSelect(row.key)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault();
                      onSelect(row.key);
                    }
                  }}
                >
                  {columns.map((column) => {
                    const field = row.fields.find(({ id }) => id === column.id);
                    const text = formatLocalDatabaseCellValue(field?.value);

                    return (
                      <td key={column.id} title={text} {...stylex.props(styles.tableCell)}>
                        {text}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
        {rows.length === 0 && (
          <div {...stylex.props(styles.tableEmpty)}>
            {rowSearch ? `No keys match “${rowSearch}”.` : 'This collection is empty.'}
          </div>
        )}
      </div>
      <div {...stylex.props(devDockPanelStyles.statusBar)}>
        <span>{rowRange}</span>
        {matchingCount > MAX_RENDERED_ROWS && (
          <span>Refine the key search to inspect later rows.</span>
        )}
      </div>
    </main>
  );
};

export default RecordTable;
