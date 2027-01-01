import {
  ActionIcon,
  // oxlint-disable-next-line stylex-migration/no-emotion-styles -- the Form's label nodes and their descendants have no slot
  createStaticStyles,
  Flexbox,
  Icon,
  Popover,
  Select,
  Switch,
  Tabs,
} from '@lobehub/ui';
import { Form, type FormFieldProps, useForm } from '@lobehub/ui/form';
import {
  ArrowDownWideNarrow,
  ArrowUpNarrowWide,
  CalendarDays,
  LayoutGrid,
  LayoutList,
  Settings2Icon,
} from 'lucide-react';
import { memo, type ReactNode, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useFetchTaskLabels } from '@/hooks/useFetchTaskLabels';
import { useGlobalStore } from '@/store/global';
import type { ScheduledTaskViewMode, TaskViewMode } from '@/store/global/initialState';
import { systemStatusSelectors } from '@/store/global/selectors';
import { useTaskStore } from '@/store/task';
import { taskLabelSelectors } from '@/store/task/selectors';
import { useHeaderActionSize } from '@/styles/density';

import type {
  TaskCompletedFilter,
  TaskGroupBy,
  TaskListViewOptions,
  TaskOrderBy,
} from './listViewOptions';
import { TASK_COMPLETED_FILTERS, toTaskLabelGroupBy } from './listViewOptions';

/** A display control the active collection fixes, so it has nothing to change. */
export type TaskListPinnedOption = 'ordering' | 'showSubTasks';

interface TasksHeaderProps {
  /** Off on a project's own page, where every task shares the one project. */
  canGroupByProject?: boolean;
  /** Off where the collection's list has no display options (the scheduled table). */
  displayOptions?: boolean;
  /** Stores a picked view; omitted, the ordinary list / board mode is written. */
  onViewModeChange?: (mode: TaskPanelViewMode) => void;
  options: TaskListViewOptions;
  /**
   * Controls the active collection overrides (see
   * `PAGINATED_COLLECTION_PINNED_OPTIONS`). They are left out of the panel
   * rather than rendered as switches that silently do nothing.
   */
  pinnedOptions?: readonly TaskListPinnedOption[];
  setOptions: (updater: (prev: TaskListViewOptions) => TaskListViewOptions) => void;
  /**
   * The active view when the collection keeps its own (the Scheduled tab's
   * calendar / table); omitted, the panel reads the ordinary list / board mode.
   */
  viewMode?: TaskPanelViewMode;
  /**
   * The views this collection offers, in tab order. The Scheduled tab has no
   * board and its table no display options, so it offers table and calendar.
   */
  viewModes?: readonly TaskPanelViewMode[];
}

/** Every view a Tasks collection can offer: list / board, or the scheduled calendar. */
export type TaskPanelViewMode = ScheduledTaskViewMode | TaskViewMode;

export const ALL_TASK_VIEW_MODES = ['list', 'kanban'] as const satisfies TaskViewMode[];

/** The tab a collection shows as active: a mode it does not offer reads as its list. */
export const resolveOfferedViewMode = (
  viewMode: TaskPanelViewMode,
  viewModes: readonly TaskPanelViewMode[],
): TaskPanelViewMode => (viewModes.includes(viewMode) ? viewMode : 'list');

/** The Form renders each item's <label> (and the nodes inside it) without a slot. */
const styles = createStaticStyles(({ css, cssVar }) => {
  return {
    form: css`
      label,
      label * {
        font-size: 13px !important;
        color: ${cssVar.colorTextSecondary} !important;
      }
    `,
  };
});

const TasksGroupConfig = memo<TasksHeaderProps>(
  ({
    canGroupByProject,
    displayOptions = true,
    options,
    pinnedOptions,
    setOptions,
    viewMode: viewModeProp,
    viewModes = ALL_TASK_VIEW_MODES,
    onViewModeChange,
  }) => {
    const [isViewConfigOpen, setIsViewConfigOpen] = useState(false);
    const isPinned = (option: TaskListPinnedOption) => !!pinnedOptions?.includes(option);
    const { t } = useTranslation('chat');
    const headerActionSmallSize = useHeaderActionSize(true);
    const storedViewMode = useGlobalStore(systemStatusSelectors.taskListViewMode);
    const viewMode = resolveOfferedViewMode(viewModeProp ?? storedViewMode, viewModes);
    const updateSystemStatus = useGlobalStore((s) => s.updateSystemStatus);
    const form = useForm();
    useFetchTaskLabels();
    const labelGroups = useTaskStore(taskLabelSelectors.labelGroups);
    const groupingOptions = useMemo<Array<{ label: string; value: TaskGroupBy }>>(
      () => [
        { label: t('taskList.groupBy.none'), value: 'none' },
        { label: t('taskList.groupBy.status'), value: 'status' },
        { label: t('taskList.groupBy.assignee'), value: 'assignee' },
        { label: t('taskList.groupBy.member'), value: 'member' },
        { label: t('taskList.groupBy.priority'), value: 'priority' },
        ...(canGroupByProject
          ? [{ label: t('taskList.groupBy.project'), value: 'project' as const }]
          : []),
        // One entry per label group: a task carries at most one label per
        // group, so each lands in exactly one group / column.
        ...labelGroups.map((group) => ({
          label: t('taskList.groupBy.labelGroup', { name: group.name }),
          value: toTaskLabelGroupBy(group.id),
        })),
      ],
      [canGroupByProject, labelGroups, t],
    );
    const boardGroupingOptions = useMemo(
      () => groupingOptions.filter((item) => item.value !== 'none'),
      [groupingOptions],
    );
    const orderOptions = useMemo<Array<{ label: string; value: TaskOrderBy }>>(
      () => [
        { label: t('taskList.orderBy.status'), value: 'status' },
        { label: t('taskList.orderBy.priority'), value: 'priority' },
        { label: t('taskList.orderBy.updatedAt'), value: 'updatedAt' },
        { label: t('taskList.orderBy.createdAt'), value: 'createdAt' },
        { label: t('taskList.orderBy.assignee'), value: 'assignee' },
        { label: t('taskList.orderBy.title'), value: 'title' },
      ],
      [t],
    );

    const subGroupingOptions = useMemo(
      () =>
        groupingOptions.filter((item) => item.value !== options.groupBy || item.value === 'none'),
      [groupingOptions, options.groupBy],
    );
    const isSubGroupingEnabled = options.groupBy !== 'none';
    const groupingSelectOptions = viewMode === 'kanban' ? boardGroupingOptions : groupingOptions;
    const groupingValue =
      viewMode === 'kanban' && options.groupBy === 'none' ? 'status' : options.groupBy;

    const groupingFormItem = {
      children: (
        <Select
          options={groupingSelectOptions}
          size={'small'}
          style={{ width: 150 }}
          value={groupingValue}
          onChange={(value: TaskGroupBy) => {
            setOptions((prev) => ({
              ...prev,
              groupBy: value,
              subGroupBy: prev.subGroupBy === value ? 'none' : prev.subGroupBy,
            }));
          }}
        />
      ),
      label: viewMode === 'kanban' ? t('taskList.form.columns') : t('taskList.form.grouping'),
    } satisfies FormFieldProps;

    const completedTasksOptions = TASK_COMPLETED_FILTERS.map((value) => ({
      label: t(`taskList.completedTasks.${value}`),
      value,
    }));

    const completedTasksFormItem = {
      children: (
        <Select
          options={completedTasksOptions}
          size={'small'}
          style={{ width: 120 }}
          value={options.completedTasks}
          onChange={(value: TaskCompletedFilter) => {
            setOptions((prev) => ({ ...prev, completedTasks: value }));
          }}
        />
      ),
      label: t('taskList.form.completedTasks'),
    } satisfies FormFieldProps;

    const showArchivedFormItem = {
      children: (
        <Switch
          checked={options.showArchived}
          size={'small'}
          onChange={(checked) => {
            setOptions((prev) => ({ ...prev, showArchived: checked }));
          }}
        />
      ),
      minWidth: undefined,
      label: t('taskList.form.showArchived'),
    } satisfies FormFieldProps;

    const formItems: FormFieldProps[] = [
      groupingFormItem,
      ...(isSubGroupingEnabled
        ? [
            {
              children: (
                <Select
                  options={subGroupingOptions}
                  size={'small'}
                  style={{ width: 150 }}
                  value={options.subGroupBy}
                  onChange={(value: TaskGroupBy) => {
                    setOptions((prev) => ({ ...prev, subGroupBy: value }));
                  }}
                />
              ),
              label: t('taskList.form.subGrouping'),
            } satisfies FormFieldProps,
          ]
        : []),
      ...(isPinned('ordering')
        ? []
        : [
            {
              children: (
                <Flexbox horizontal align={'center'} gap={8}>
                  <ActionIcon
                    size={'small'}
                    icon={
                      options.orderDirection === 'asc' ? ArrowDownWideNarrow : ArrowUpNarrowWide
                    }
                    onClick={() => {
                      setOptions((prev) => ({
                        ...prev,
                        orderDirection: prev.orderDirection === 'asc' ? 'desc' : 'asc',
                      }));
                    }}
                  />
                  <Select
                    options={orderOptions}
                    size={'small'}
                    style={{ width: 112 }}
                    value={options.orderBy}
                    onChange={(value: TaskOrderBy) => {
                      setOptions((prev) => ({ ...prev, orderBy: value }));
                    }}
                  />
                </Flexbox>
              ),
              label: t('taskList.form.ordering'),
            } satisfies FormFieldProps,
          ]),
      {
        children: (
          <Switch
            checked={options.orderCompletedByRecency}
            size={'small'}
            onChange={(checked) => {
              setOptions((prev) => ({ ...prev, orderCompletedByRecency: checked }));
            }}
          />
        ),
        minWidth: undefined,
        label: t('taskList.form.orderCompletedByRecency'),
      },
      completedTasksFormItem,
      showArchivedFormItem,
      ...(isPinned('showSubTasks')
        ? []
        : [
            {
              children: (
                <Switch
                  checked={options.showSubTasks}
                  size={'small'}
                  onChange={(checked) => {
                    setOptions((prev) => ({ ...prev, showSubTasks: checked }));
                  }}
                />
              ),
              minWidth: undefined,
              label: t('taskList.form.showSubTasks'),
            } satisfies FormFieldProps,
          ]),
      // Only meaningful once sub-tasks are on the list — otherwise the toggle
      // would sit there controlling nothing.
      ...(options.showSubTasks || isPinned('showSubTasks')
        ? [
            {
              children: (
                <Switch
                  checked={options.nestedSubTasks}
                  size={'small'}
                  onChange={(checked) => {
                    setOptions((prev) => ({ ...prev, nestedSubTasks: checked }));
                  }}
                />
              ),
              minWidth: undefined,
              label: t('taskList.form.nestedSubTasks'),
            } satisfies FormFieldProps,
          ]
        : []),
    ];
    const boardFormItems = [groupingFormItem, completedTasksFormItem, showArchivedFormItem];

    const viewModeTabs = {
      calendar: {
        icon: <Icon icon={CalendarDays} />,
        key: 'calendar',
        label: t('taskList.view.calendar'),
      },
      kanban: { icon: <Icon icon={LayoutGrid} />, key: 'kanban', label: t('taskList.view.board') },
      list: { icon: <Icon icon={LayoutList} />, key: 'list', label: t('taskList.view.list') },
    } satisfies Record<
      TaskPanelViewMode,
      { icon: ReactNode; key: TaskPanelViewMode; label: string }
    >;

    const panelContent = (
      <Flexbox gap={12} width={280}>
        <Tabs
          activeKey={viewMode}
          items={viewModes.map((mode) => viewModeTabs[mode])}
          styles={{
            list: { display: 'flex', width: '100%' },
            tab: { flex: 1 },
          }}
          onChange={(key) => {
            if (onViewModeChange) onViewModeChange(key as TaskPanelViewMode);
            else
              updateSystemStatus(
                { taskListViewMode: key as TaskViewMode },
                'updateTaskListViewMode',
              );
          }}
        />
        {/* The calendar places tasks by date alone; it has no display options. */}
        {displayOptions && viewMode !== 'calendar' && (
          <Form
            className={styles.form}
            form={form}
            items={viewMode === 'kanban' ? boardFormItems : formItems}
            itemsType={'flat'}
            variant={'borderless'}
            styles={{
              item: { paddingBlock: 4, paddingInline: 0 },
            }}
          />
        )}
      </Flexbox>
    );

    return (
      <Popover
        arrow={false}
        content={panelContent}
        open={isViewConfigOpen}
        placement={'bottomRight'}
        trigger={['click']}
        onOpenChange={setIsViewConfigOpen}
      >
        <ActionIcon icon={Settings2Icon} size={headerActionSmallSize} />
      </Popover>
    );
  },
);

export default TasksGroupConfig;
