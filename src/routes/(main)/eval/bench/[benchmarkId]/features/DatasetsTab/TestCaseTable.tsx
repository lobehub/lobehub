import {
  ActionIcon,
  Button,
  createStaticStyles,
  cssVar,
  DropdownMenu,
  Flexbox,
  Input,
  Pagination,
  Table,
  type TableColumn,
  Text,
} from '@lobehub/ui';
import { Ellipsis, ExternalLink, FileUp, Pencil, Plus, Search, Trash2 } from 'lucide-react';
import { memo, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { densityVars } from '@/styles/densityVars';

import SegmentBar from '../../../../features/SegmentBar';

const styles = createStaticStyles(({ css }) => ({
  filterButton: css`
    cursor: pointer;

    padding-block: 4px;
    padding-inline: 8px;
    border: none;

    font-size: ${cssVar.fontSizeSM};
    font-weight: 500;
    text-transform: capitalize;

    background: transparent;

    transition:
      color 0.15s ease,
      background 0.15s ease;

    &[data-active='true'] {
      color: ${cssVar.colorText};
      background: ${cssVar.colorFillSecondary};
    }

    &[data-active='false'] {
      color: ${cssVar.colorTextTertiary};

      &:hover {
        color: ${cssVar.colorText};
      }
    }

    &:not(:first-child) {
      border-inline-start: 1px solid ${cssVar.colorBorderSecondary};
    }

    &:focus-visible {
      outline: 2px solid ${cssVar.colorPrimary};
      outline-offset: -1px;
    }

    @media (prefers-reduced-motion: reduce) {
      transition: none;
    }
  `,
  filterContainer: css`
    overflow: hidden;
    display: flex;
    border: 1px solid ${cssVar.colorBorderSecondary};
    border-radius: ${cssVar.borderRadiusSM};
  `,
  filtersRow: css`
    display: flex;
    align-items: center;
    justify-content: space-between;

    padding-block: ${densityVars.contentGap};
    padding-inline: ${densityVars.cardPadding};
    border-block-end: 1px solid ${cssVar.colorBorderSecondary};
  `,
  // Summary strip — leads the table with the case total as a mono figure plus a
  // proportional read of the difficulty mix across the loaded cases.
  summaryDot: css`
    width: 8px;
    height: 8px;
    border-radius: 999px;
  `,
  summaryRow: css`
    display: flex;
    gap: ${densityVars.sectionGap};
    align-items: center;

    padding-block: ${densityVars.contentGap};
    padding-inline: ${densityVars.cardPadding};
    border-block-end: 1px solid ${cssVar.colorBorderSecondary};
  `,
  summaryValue: css`
    font-family: ${cssVar.fontFamilyCode};
    font-size: ${cssVar.fontSizeLG};
    font-weight: 600;
    line-height: 1;
    color: ${cssVar.colorText};
  `,
  table: css`
    .row-selected > td,
    .row-selected:hover > td {
      background: ${cssVar.colorPrimaryBg};
    }
  `,
  tableHeader: css`
    font-size: ${cssVar.fontSizeSM};
    color: ${cssVar.colorTextTertiary};
  `,
}));

interface TestCaseTableProps {
  datasetEvalMode?: string | null;
  diffFilter: 'all' | 'easy' | 'medium' | 'hard';
  onAddCase?: () => void;
  onDelete?: (testCase: any) => void;
  onDiffFilterChange: (filter: 'all' | 'easy' | 'medium' | 'hard') => void;
  onEdit?: (testCase: any) => void;
  onImport?: () => void;
  /** Navigate to the case definition page. */
  onOpen?: (testCase: any) => void;
  onPageChange: (page: number, pageSize: number) => void;
  onPreview?: (testCase: any) => void;
  onSearchChange: (value: string) => void;
  pagination: { current: number; pageSize: number };
  readOnly?: boolean;
  search: string;
  selectedId?: string;
  testCases: any[];
  total: number;
}

const TestCaseTable = memo<TestCaseTableProps>(
  ({
    testCases,
    total,
    search,
    diffFilter,
    datasetEvalMode,
    pagination,
    onSearchChange,
    onDiffFilterChange,
    onPageChange,
    onPreview,
    onEdit,
    onOpen,
    onDelete,
    onAddCase,
    onImport,
    selectedId,
    readOnly,
  }) => {
    const { t } = useTranslation('eval');

    // Difficulty mix across the loaded cases — fuels the summary strip's
    // proportional bar and labeled counts. Cases without a difficulty are ignored.
    const difficulty = useMemo(() => {
      const counts = { easy: 0, hard: 0, medium: 0 };
      for (const c of testCases) {
        const d = c?.metadata?.difficulty as 'easy' | 'hard' | 'medium' | undefined;
        if (d === 'easy' || d === 'medium' || d === 'hard') counts[d] += 1;
      }
      const tagged = counts.easy + counts.medium + counts.hard;
      return {
        counts,
        segments: [
          { color: cssVar.colorSuccess, value: counts.easy },
          { color: cssVar.colorWarning, value: counts.medium },
          { color: cssVar.colorError, value: counts.hard },
        ],
        tagged,
      };
    }, [testCases]);

    const columns: TableColumn<any>[] = useMemo(() => {
      const base: TableColumn<any>[] = [
        {
          dataIndex: 'id',
          key: 'index',
          render: (_: any, __: any, index: number) => (
            <span
              style={{
                color: cssVar.colorTextTertiary,
                fontFamily: cssVar.fontFamilyCode,
                fontSize: 12,
              }}
            >
              {(pagination.current - 1) * pagination.pageSize + index + 1}
            </span>
          ),
          title: '#',
          width: 48,
        },
        {
          key: 'input',
          render: (_: any, record: any) => (
            <p
              style={{
                color: cssVar.colorText,
                margin: 0,
                whiteSpace: 'pre-wrap',
                wordBreak: 'break-word',
              }}
            >
              {record.content?.input}
            </p>
          ),
          title: t('table.columns.input'),
        },
        {
          ellipsis: true,
          key: 'expected',
          render: (_: any, record: any) => (
            <span style={{ color: cssVar.colorTextSecondary }}>
              {record.content?.expected || '-'}
            </span>
          ),
          title: t('table.columns.expected'),
          width: 200,
        },
        {
          dataIndex: 'evalMode',
          key: 'evalMode',
          render: (text: string) => {
            const effective = text ?? datasetEvalMode;
            if (!effective) return <span style={{ color: cssVar.colorTextQuaternary }}>-</span>;
            const isInherited = !text && !!datasetEvalMode;
            return (
              <span
                style={{
                  color: isInherited ? cssVar.colorTextQuaternary : cssVar.colorTextSecondary,
                  fontSize: 12,
                  fontStyle: isInherited ? 'italic' : 'normal',
                }}
              >
                {t(`evalMode.${effective}` as any)}
              </span>
            );
          },
          title: t('table.columns.evalMode'),
          width: 120,
        },
        {
          key: 'category',
          render: (_: any, record: any) => (
            <span style={{ color: cssVar.colorTextTertiary, fontSize: 12 }}>
              {record.content?.category || '-'}
            </span>
          ),
          title: t('table.columns.category'),
          width: 120,
        },
      ];

      if (!readOnly) {
        base.push({
          key: 'actions',
          render: (_: any, record: any) => (
            <div onClick={(e) => e.stopPropagation()}>
              <DropdownMenu
                trigger={['click']}
                items={[
                  ...(onOpen
                    ? [
                        {
                          icon: <ExternalLink size="1em" />,
                          key: 'open',
                          label: t('testCaseDetail.open'),
                          onClick: () => onOpen(record),
                        },
                        { type: 'divider' as const },
                      ]
                    : []),
                  {
                    icon: <Pencil size="1em" />,
                    key: 'edit',
                    label: t('common.edit'),
                    onClick: () => onEdit?.(record),
                  },
                  { type: 'divider' as const },
                  {
                    danger: true,
                    icon: <Trash2 size="1em" />,
                    key: 'delete',
                    label: t('common.delete'),
                    onClick: () => onDelete?.(record),
                  },
                ]}
              >
                <ActionIcon icon={Ellipsis} size="small" />
              </DropdownMenu>
            </div>
          ),
          width: 48,
        });
      }

      return base;
    }, [pagination, readOnly, onEdit, onOpen, onDelete, t, datasetEvalMode]);

    return (
      <>
        <div className={styles.summaryRow}>
          <Flexbox gap={2}>
            <span className={styles.summaryValue}>{total}</span>
            <Text color={cssVar.colorTextTertiary} fontSize={12}>
              {t('benchmark.detail.stats.cases')}
            </Text>
          </Flexbox>
          {difficulty.tagged > 0 && (
            <Flexbox flex={1} gap={6} style={{ maxWidth: 320, minWidth: 0 }}>
              <SegmentBar segments={difficulty.segments} />
              <Flexbox horizontal gap={12} style={{ flexWrap: 'wrap' }}>
                {(['easy', 'medium', 'hard'] as const).map((d) => (
                  <Flexbox horizontal align="center" gap={6} key={d}>
                    <span
                      className={styles.summaryDot}
                      style={{
                        background:
                          d === 'easy'
                            ? cssVar.colorSuccess
                            : d === 'medium'
                              ? cssVar.colorWarning
                              : cssVar.colorError,
                      }}
                    />
                    <Text color={cssVar.colorTextTertiary} fontSize={12}>
                      {t(`difficulty.${d}`)} {difficulty.counts[d]}
                    </Text>
                  </Flexbox>
                ))}
              </Flexbox>
            </Flexbox>
          )}
        </div>
        <div className={styles.filtersRow}>
          <Flexbox horizontal align="center" gap={8}>
            <Input
              placeholder={t('testCase.search.placeholder')}
              prefix={<Search size="1em" />}
              size="small"
              style={{ fontSize: 12, width: 192 }}
              value={search}
              onChange={(e) => {
                onSearchChange(e.target.value);
              }}
            />
            <div className={styles.filterContainer}>
              {(['all', 'easy', 'medium', 'hard'] as const).map((f) => (
                <button
                  className={styles.filterButton}
                  data-active={diffFilter === f}
                  key={f}
                  onClick={() => {
                    onDiffFilterChange(f);
                  }}
                >
                  {f}
                </button>
              ))}
            </div>
          </Flexbox>
          {!readOnly && (
            <Flexbox horizontal gap={8}>
              <Button icon={FileUp} size="small" onClick={onImport}>
                {t('testCase.actions.import')}
              </Button>
              <Button icon={Plus} size="small" variant="primary" onClick={onAddCase}>
                {t('testCase.actions.add')}
              </Button>
            </Flexbox>
          )}
        </div>
        <div className={styles.table}>
          <Table
            classNames={{ header: { cell: styles.tableHeader } }}
            columns={columns}
            dataSource={testCases}
            pagination={false}
            rowClassName={(record) => (record.id === selectedId ? 'row-selected' : '')}
            rowKey="id"
            size="small"
            onRow={
              readOnly
                ? undefined
                : (record) => ({
                    onClick: () => onPreview?.(record),
                  })
            }
          />
        </div>
        {total > pagination.pageSize && (
          <Flexbox
            horizontal
            align="center"
            justify="end"
            style={{ paddingBlock: 12, paddingInline: 16 }}
          >
            <Pagination
              current={pagination.current}
              pageSize={pagination.pageSize}
              size="small"
              total={total}
              onChange={onPageChange}
            />
          </Flexbox>
        )}
      </>
    );
  },
);

export default TestCaseTable;
