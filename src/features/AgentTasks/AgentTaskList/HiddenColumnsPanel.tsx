import type { TaskStatus } from '@lobechat/types';
import { createStaticStyles, cx, Icon, Text, Tooltip } from '@lobehub/ui';
import { PanelRightClose, PanelRightOpen } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { ICON_SIZE } from '@/const/iconSize';
import { densityVars } from '@/styles/densityVars';

import TaskStatusIcon from '../features/TaskStatusIcon';

export const HIDDEN_PANEL_WIDTH = {
  collapsed: 36,
  expanded: 220,
};

const styles = createStaticStyles(({ css, cssVar }) => ({
  card: css`
    cursor: pointer;

    display: flex;
    gap: 8px;
    align-items: center;

    padding-block: 8px;
    padding-inline: 10px;
    border: 1px solid ${cssVar.colorBorderSecondary};
    border-radius: ${cssVar.borderRadiusLG};

    background: ${cssVar.colorBgContainer};

    transition: border-color 0.2s;

    &:hover {
      border-color: ${cssVar.colorPrimaryBorder};
    }
  `,
  collapsedHeader: css`
    cursor: pointer;

    display: flex;
    flex-direction: column;
    gap: 8px;
    align-items: center;

    padding-block: ${densityVars.contentGap};
    padding-inline: 6px;

    color: ${cssVar.colorTextSecondary};
  `,
  count: css`
    margin-inline-start: auto;
    color: ${cssVar.colorTextTertiary};
  `,
  header: css`
    cursor: pointer;

    display: flex;
    gap: 6px;
    align-items: center;

    padding-block: 10px 8px;
    padding-inline: 6px;

    font-size: 13px;
    color: ${cssVar.colorTextSecondary};
  `,
  list: css`
    display: flex;
    flex-direction: column;
    gap: 6px;

    padding-block: 4px 12px;
    padding-inline: 2px;
  `,
  panel: css`
    display: flex;
    flex-direction: column;
    flex-shrink: 0;

    max-height: 100%;
    margin-inline-start: auto;
    padding-inline: 8px;
    border-radius: ${cssVar.borderRadiusLG};

    background: ${cssVar.colorFillQuaternary};
  `,
  verticalLabel: css`
    writing-mode: vertical-rl;
    font-size: 12px;
    font-weight: 500;
    letter-spacing: 0.02em;
  `,
}));

interface HiddenColumn {
  columnKey: string;
  label: string;
  statusIcon?: TaskStatus;
  total: number;
}

interface HiddenColumnsPanelProps {
  collapsed: boolean;
  columns: HiddenColumn[];
  onRestore: (columnKey: string) => void;
  onToggleCollapsed: (next: boolean) => void;
}

const HiddenColumnsPanel = memo<HiddenColumnsPanelProps>(
  ({ collapsed, columns, onRestore, onToggleCollapsed }) => {
    const { t } = useTranslation('chat');

    if (columns.length === 0) return null;

    const title = t('taskList.kanban.hiddenColumns');

    if (collapsed) {
      return (
        <div
          className={styles.panel}
          style={{ width: HIDDEN_PANEL_WIDTH.collapsed }}
          onClick={() => onToggleCollapsed(false)}
        >
          <Tooltip title={title}>
            <div className={styles.collapsedHeader}>
              <Icon icon={PanelRightOpen} size={ICON_SIZE.md} />
              <Text className={styles.verticalLabel} type={'secondary'}>
                {title}
              </Text>
            </div>
          </Tooltip>
        </div>
      );
    }

    return (
      <div className={styles.panel} style={{ width: HIDDEN_PANEL_WIDTH.expanded }}>
        <div className={styles.header} onClick={() => onToggleCollapsed(true)}>
          <Text fontSize={13} weight={500}>
            {title}
          </Text>
          <Text className={styles.count} fontSize={12}>
            {columns.length}
          </Text>
          <Icon icon={PanelRightClose} />
        </div>
        <div className={styles.list}>
          {columns.map((column) => (
            <div
              className={cx(styles.card)}
              key={column.columnKey}
              title={t('taskList.kanban.showColumn')}
              onClick={() => onRestore(column.columnKey)}
            >
              {column.statusIcon && (
                <TaskStatusIcon size={ICON_SIZE.xs} status={column.statusIcon} />
              )}
              <Text fontSize={13}>{column.label}</Text>
              <Text className={styles.count} fontSize={12}>
                {column.total}
              </Text>
            </div>
          ))}
        </div>
      </div>
    );
  },
);

export default HiddenColumnsPanel;
