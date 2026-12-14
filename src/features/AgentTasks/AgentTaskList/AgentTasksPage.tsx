import {
  ActionIcon,
  Button,
  Flexbox,
  Icon,
  Pagination,
  Spin,
  TabsIndicator,
  TabsList,
  TabsRoot,
  TabsTab,
  Text,
} from '@lobehub/ui';
import { CalendarDays, LayoutList, Plus } from 'lucide-react';
import { memo, type ReactNode, useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useSearchParams } from 'react-router';

import { useActiveWorkspaceId } from '@/business/client/hooks/useActiveWorkspaceId';
import NavHeader from '@/features/NavHeader';
import ToggleRightPanelButton from '@/features/RightPanel/ToggleRightPanelButton';
import WideScreenContainer from '@/features/WideScreenContainer';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { useIsMobile } from '@/hooks/useIsMobile';
import { usePermission } from '@/hooks/usePermission';
import { useGlobalStore } from '@/store/global';
import type { ScheduledTaskViewMode, TaskViewMode } from '@/store/global/initialState';
import { systemStatusSelectors } from '@/store/global/selectors';
import { useTaskStore } from '@/store/task';
import { taskLabelSelectors, taskListSelectors } from '@/store/task/selectors';
import {
  SCHEDULED_TASK_RECENT_RUNS,
  TASK_COLLECTION_PAGE_SIZE,
} from '@/store/task/slices/list/action';
import { useHeaderActionSize } from '@/styles/density';
import { isMobileSurface } from '@/utils/mobileSurface';

import { AgentGoalsAndTasksTabs } from '../AgentGoalsAndTasksTabs';
import { createTaskModal } from '../CreateTaskModal';
import { useTaskProjectList } from '../features/useTaskProjectList';
import { ScheduledTaskTable } from '../ScheduledTaskTable';
import Breadcrumb from '../shared/Breadcrumb';
import {
  resolveMyTaskScope,
  resolveTaskCollection,
  type TaskCollection,
  taskCollectionParam,
} from '../shared/taskCollection';
import { taskDetailPath } from '../shared/taskDetailPath';
import { TaskListOriginContext } from '../shared/taskListOrigin';
import TaskCalendar from '../TaskCalendar';
import CreateTaskInlineEntry from './CreateTaskInlineEntry';
import EmptyState from './EmptyState';
import {
  pickOfferedTaskFilter,
  setTaskFilterContent,
  TaskFilterBar,
  TaskFilterButton,
  taskListFilterScopeKey,
  TaskListFind,
  useTaskFilterFields,
  useTaskListFilter,
} from './filter';
import KanbanBoard from './KanbanBoard';
import type { TaskListViewOptions } from './listViewOptions';
import {
  dropMissingLabelGroupings,
  dropProjectGrouping,
  normalizeTaskListViewOptions,
  toStoredTaskListViewOptions,
} from './listViewOptions';
import { getMyTaskListOptions } from './myTaskListOptions';
import { shouldRenderTaskAgentPanelToggle } from './taskAgentPanelToggle';
import TaskList from './TaskList';
import TaskListVisibilityFilter from './TaskListVisibilityFilter';
import TasksGroupConfig from './TasksGroupConfig';
import { taskListCollapseScopeKey } from './useTaskListGroupCollapse';

interface TaskCreateActionBehaviorParams {
  canCreateTask: boolean;
  inlineCollapsed: boolean;
  viewMode: TaskViewMode;
}

export const getTaskCreateActionBehavior = ({
  canCreateTask,
  inlineCollapsed,
  viewMode,
}: TaskCreateActionBehaviorParams) => {
  const shouldExpandInline = inlineCollapsed && viewMode === 'list';

  return {
    disabled: shouldExpandInline ? false : !canCreateTask,
    mode: shouldExpandInline ? 'inline' : 'modal',
  } as const;
};

interface TaskPageHeaderVisibilityParams {
  agentId?: string;
  isEmptyHero: boolean;
  isMobile: boolean;
  /** The mobile bundle, whose header already leads back to the scope. */
  mobileSurface?: boolean;
  projectId?: string;
}

export const getTaskPageHeaderVisibility = ({
  agentId,
  isEmptyHero,
  isMobile,
  mobileSurface = false,
  projectId,
}: TaskPageHeaderVisibilityParams) => {
  // The global page's own crumb is the `tasks` tab, so the breadcrumb only
  // earns its place once the list is scoped to an agent or a project.
  const isScoped = !!(agentId || projectId);
  const isGlobalEmpty = !isScoped && isEmptyHero;

  return {
    // The mobile header only fits the tabs; its back button and the agent /
    // project drawer already lead to the scope the breadcrumb names. A narrow
    // desktop window has neither, so it keeps the breadcrumb.
    showBreadcrumb: isScoped && !mobileSurface,
    showTaskAgentPanelToggle: !isGlobalEmpty && shouldRenderTaskAgentPanelToggle(isMobile),
    showViewOptions: !isGlobalEmpty,
  };
};

/**
 * Whether the header treats the page as empty (hiding the view options). A list
 * that is empty only because its tasks are archived is not: the view options
 * carry "Show archived", the one way back to those tasks.
 */
export const resolveHeaderEmptyHero = ({
  hasOnlyArchivedTasks,
  isEmptyHero,
  isOrdinaryCollection,
}: {
  hasOnlyArchivedTasks: boolean;
  isEmptyHero: boolean;
  isOrdinaryCollection: boolean;
}) => isOrdinaryCollection && isEmptyHero && !hasOnlyArchivedTasks;

/**
 * Which request the header's refresh spinner follows: the surface actually
 * rendered. The scheduled calendar loads (and polls) its own month, so it gets
 * none; the empty hero replaces the board, so there the page's list request is
 * what the user sees.
 */
export const resolveHeaderRefreshing = ({
  boardRevalidating,
  collectionRevalidating,
  isBoardView,
  isCalendarView,
  isEmptyHero,
  isMineBoard,
  isOrdinaryCollection,
  listRevalidating,
}: {
  boardRevalidating: boolean;
  collectionRevalidating: boolean;
  isBoardView: boolean;
  isCalendarView: boolean;
  isEmptyHero: boolean;
  isMineBoard: boolean;
  isOrdinaryCollection: boolean;
  listRevalidating: boolean;
}): boolean => {
  if (isCalendarView) return false;
  if (isOrdinaryCollection) {
    return isBoardView && !isEmptyHero ? boardRevalidating : listRevalidating;
  }
  return isMineBoard ? boardRevalidating : collectionRevalidating;
};

interface AgentTasksPageProps {
  /**
   * When provided, the page is scoped to a single agent's tasks; otherwise it
   * shows tasks across all agents.
   */
  agentId?: string;
  /** Extra header actions of the task list, e.g. a project's Linear sync. */
  headerActions?: ReactNode;
  /** When provided, shows the complete task workspace scoped to one project. */
  projectId?: string;
}

const COLLECTION_PAGE_SIZE = TASK_COLLECTION_PAGE_SIZE;

export const clampCollectionPage = (page: number, total: number): number =>
  Math.min(page, Math.max(1, Math.ceil(total / COLLECTION_PAGE_SIZE)));

/**
 * View options every paginated (server-sliced) collection pins, because a
 * client-side reorder or cut would only ever apply to the fetched page:
 * - ordering follows the server's updatedAt DESC page order. `compareTaskItems`
 *   inverts `orderDirection` for the date columns (see
 *   `effectiveOrderDirection`), so the token that renders newest-first is 'asc';
 * - every fetched row renders. With `showSubTasks: false` `TaskList` folds a
 *   child away whenever its parent shares the page, which would leave the page
 *   sparse while `total` still counts the hidden rows. Nesting (when enabled)
 *   still tucks a child under a parent that is on the same page. Likewise the
 *   `completedTasks` cut is applied server-side before pagination; repeating it
 *   on the page with the browser clock could drop rows `total` still counts.
 * Grouping stays client-side — it only arranges the rows of the current page.
 */
const PAGINATED_COLLECTION_VIEW = {
  completedTasks: 'all',
  orderBy: 'updatedAt',
  orderDirection: 'asc',
  showSubTasks: true,
} as const;

/**
 * The scheduled tab renders its own table (`ScheduledTaskTable`), sectioned by
 * what each schedule is doing. A stored grouping belongs to the ordinary list
 * and is set aside here.
 */
export const getScheduledTaskViewOptions = (
  viewOptions: TaskListViewOptions,
): TaskListViewOptions => ({
  ...viewOptions,
  ...PAGINATED_COLLECTION_VIEW,
  groupBy: 'none',
  subGroupBy: 'none',
});

/**
 * Whether a collection's project groups need the project list to be told apart.
 * Judged on what the collection renders: the scheduled tab never groups by
 * project, so a stored `project` must not hold it behind the project request.
 */
export const collectionGroupsByProject = (
  collection: TaskCollection,
  viewOptions: TaskListViewOptions,
): boolean => {
  const { groupBy, subGroupBy } =
    collection === 'scheduled' ? getScheduledTaskViewOptions(viewOptions) : viewOptions;
  return groupBy === 'project' || subGroupBy === 'project';
};

/**
 * "My tasks" additionally sends `completedTasks` as a server filter
 * (`getVisibleTaskStatuses` / `getCompletedWithin`) rather than applying it to
 * the fetched page.
 */
export const getMyTaskViewOptions = (viewOptions: TaskListViewOptions): TaskListViewOptions => ({
  ...viewOptions,
  ...PAGINATED_COLLECTION_VIEW,
});

/**
 * The display controls `PAGINATED_COLLECTION_VIEW` overrides, so the config
 * panel can leave them out instead of offering a switch that changes nothing:
 * ordering follows the server page, and every fetched row renders.
 */
export const PAGINATED_COLLECTION_PINNED_OPTIONS = ['ordering', 'showSubTasks'] as const;

/**
 * The views the scheduled tab offers, in header tab order: its schedule table
 * first (the default) and its calendar, no board.
 */
export const SCHEDULED_TASK_VIEW_MODES = [
  'list',
  'calendar',
] as const satisfies ScheduledTaskViewMode[];

/**
 * Which surface a collection renders. Single-sourced because every collection
 * that is offered a view switch has to answer it: "My tasks" rendered its list
 * unconditionally while still showing the switch, so picking Board did nothing
 * at all. The ordinary collections follow the list / board mode. Only recurring
 * tasks have a time, so only the scheduled tab has a calendar, on its own
 * mode (the table unless the calendar was picked); it has no board.
 */
export const resolveTaskCollectionView = (
  collection: TaskCollection,
  viewMode: TaskViewMode,
  scheduledViewMode: ScheduledTaskViewMode = 'list',
  /** Off on a narrow screen: a month grid's seven columns do not fit a phone. */
  calendarAvailable = true,
): 'board' | 'calendar' | 'list' => {
  if (collection === 'scheduled') {
    return scheduledViewMode === 'calendar' && calendarAvailable ? 'calendar' : 'list';
  }
  return viewMode === 'kanban' ? 'board' : 'list';
};

const AgentTasksPage = memo<AgentTasksPageProps>(({ agentId, headerActions, projectId }) => {
  const { t } = useTranslation('chat');
  const headerActionSmallSize = useHeaderActionSize(true);
  const navigate = useWorkspaceAwareNavigate();
  const isMobile = useIsMobile();
  const { allowed: canCreateTask, reason } = usePermission('create_content');
  const viewMode = useGlobalStore(systemStatusSelectors.taskListViewMode);
  const scheduledViewMode = useGlobalStore(systemStatusSelectors.scheduledTaskViewMode);
  const [searchParams, setSearchParams] = useSearchParams();
  // This list's own URL, filters included: task details opened from here carry
  // it so their breadcrumb returns to this exact view.
  const { pathname, search } = useLocation();
  const taskListOrigin = `${pathname}${search}`;
  const [collectionPage, setCollectionPage] = useState(1);
  const activeWorkspaceId = useActiveWorkspaceId();
  // Member assignment is a workspace concept (a task now carries a member
  // owner alongside its executor agent), so "My tasks" only earns its tab on
  // the global page of a workspace: personal mode has no members, and the
  // agent/project scopes keep their own focused lists.
  const showMineCollection = !!activeWorkspaceId && !agentId && !projectId;
  const collection = resolveTaskCollection(searchParams, { allowMine: showMineCollection });
  const isScheduledCollection = collection === 'scheduled';
  const isMineCollection = collection === 'mine';
  const isOrdinaryCollection = collection === 'tasks';
  const myTaskScope = resolveMyTaskScope(searchParams);
  // "My tasks" honours the list/board switch like the ordinary tab does; the
  // board fetches its own server groups, so the paginated list fetch below is
  // gated off while it is up.
  const collectionView = resolveTaskCollectionView(
    collection,
    viewMode,
    scheduledViewMode,
    !isMobile,
  );
  const isBoardView = collectionView === 'board';
  const isCalendarView = collectionView === 'calendar';
  const isMineBoard = isMineCollection && isBoardView;
  // The Linear-style filter is kept per list scope (workspace + page) and
  // applied server-side by every collection, so paginated pages and board
  // columns count only the matching tasks.
  const filterFields = useTaskFilterFields({ agentId, projectId });
  const pageScope = taskListFilterScopeKey({ agentId, projectId, workspaceId: activeWorkspaceId });
  const [storedFilter, setFilter] = useTaskListFilter(pageScope);
  const filter = useMemo(
    () =>
      pickOfferedTaskFilter(
        storedFilter,
        filterFields.map((field) => field.key),
      ),
    [filterFields, storedFilter],
  );
  const hasFilter = !!filter;
  const rawViewOptions = useGlobalStore(systemStatusSelectors.taskListViewOptions);
  // Joined into a string so the selector returns a stable primitive.
  const labelGroupIdsKey = useTaskStore((s) =>
    taskLabelSelectors.isLabelsInit(s)
      ? taskLabelSelectors
          .labelGroups(s)
          .map((group) => group.id)
          .join(',')
      : undefined,
  );
  // The one read of the project list for this page; rows map ids through its cache.
  const {
    enabled: projectsEnabled,
    error: projectsError,
    projects,
    retry: retryProjects,
  } = useTaskProjectList();
  const canGroupByProject = projectsEnabled && !projectId;
  const viewOptions = useMemo(() => {
    const options = dropMissingLabelGroupings(
      normalizeTaskListViewOptions(rawViewOptions),
      labelGroupIdsKey === undefined
        ? undefined
        : new Set(labelGroupIdsKey.split(',').filter(Boolean)),
    );
    return canGroupByProject ? options : dropProjectGrouping(options);
  }, [canGroupByProject, rawViewOptions, labelGroupIdsKey]);
  // Project groups cannot be told apart until the list that names them loads, so
  // a list view holds its skeleton, or surfaces the failure, instead of
  // flashing every task under "No project".
  const needsProjectList = !projects && collectionGroupsByProject(collection, viewOptions);
  const projectListError = needsProjectList ? projectsError : undefined;
  const isProjectListPending = needsProjectList && !projectsError;
  // Group headers of the ordinary list offer the board's column create entry.
  const groupCreateScope = useMemo(
    () => (canCreateTask ? { agentId, projectId } : undefined),
    [agentId, canCreateTask, projectId],
  );
  const useFetchTaskList = useTaskStore((s) => s.useFetchTaskList);
  // Keep the sync handle for `error` + `mutate` (the error/Retry state) and the
  // `queryKey` the rows are read by. Every scope splits automated work out of the ordinary tab — it is the
  // scheduled tab's content, and listing it twice makes the split meaningless.
  // `complete`: this tab groups and sorts client-side with no pagination, so
  // it needs the whole list — one server page would drop every task older
  // than the newest 50 once the workspace grows past that. The scheduled and
  // "My tasks" tabs render their own paginated collections, so the fetch is
  // gated to the ordinary tab; and the kanban view fetches its own server
  // groups, so there only the single page behind the empty-hero decision runs.
  // The calendar fetches its own month, so there too only that first page runs.
  const isListView = collectionView === 'list';
  const listScope = projectId
    ? { projectId, visibility: 'all' as const }
    : agentId
      ? { agentId }
      : { allAgents: true };
  const { error, isLoading, isRevalidating, mutate, queryKey } = useFetchTaskList({
    ...listScope,
    automated: false,
    complete: isListView,
    enabled: isOrdinaryCollection,
    filter,
    includeArchived: viewOptions.showArchived,
  });
  // Drive the loading/empty boundary off the store entry of this exact query:
  // each scope / visibility is its own entry, so the settled signal and the
  // rows always describe the same list (a persisted entry paints at once).
  const isTaskListInit = useTaskStore(taskListSelectors.isTaskListInit(queryKey));
  const setActiveTaskListKey = useTaskStore((s) => s.setActiveTaskListKey);
  // The task manager agent reads this page's list as "the viewed list".
  useEffect(() => {
    setActiveTaskListKey(queryKey, hasFilter);
    return () => setActiveTaskListKey(undefined);
  }, [hasFilter, queryKey, setActiveTaskListKey]);
  // An empty result under a filter is "nothing matches", not a fresh
  // workspace: keep the header (and the way out of the filter) on screen.
  const isListEmpty = useTaskStore(taskListSelectors.isListEmpty(queryKey));
  const isEmptyHero = isListEmpty && !hasFilter;
  // The empty hero hides the view options, and with them "Show archived". When
  // only archived tasks remain, keep the options reachable so they can come back.
  const { queryKey: archivedProbeKey } = useFetchTaskList({
    ...listScope,
    automated: false,
    enabled: isOrdinaryCollection && isEmptyHero && !viewOptions.showArchived,
    includeArchived: true,
  });
  const hasOnlyArchivedTasks = useTaskStore(
    (s) =>
      !!archivedProbeKey &&
      taskListSelectors.isTaskListInit(archivedProbeKey)(s) &&
      !taskListSelectors.isListEmpty(archivedProbeKey)(s),
  );
  const useFetchScheduledTaskList = useTaskStore((s) => s.useFetchScheduledTaskList);
  const scheduledSWR = useFetchScheduledTaskList({
    agentId,
    enabled: isScheduledCollection,
    filter,
    limit: COLLECTION_PAGE_SIZE,
    offset: (collectionPage - 1) * COLLECTION_PAGE_SIZE,
    projectId,
    recentRuns: SCHEDULED_TASK_RECENT_RUNS,
  });
  const useFetchMyTaskList = useTaskStore((s) => s.useFetchMyTaskList);
  const mineSWR = useFetchMyTaskList({
    ...getMyTaskListOptions({ filter, page: collectionPage, scope: myTaskScope, viewOptions }),
    enabled: isMineCollection && !isMineBoard,
  });
  // The scheduled and "My tasks" tabs share one paginated-list shape; pick the
  // active tab's SWR handle so the pagination/empty/error plumbing is written
  // once.
  const collectionSWR = isMineCollection ? mineSWR : scheduledSWR;
  const collectionTasks = collectionSWR.data?.data ?? [];
  const collectionTasksTotal = collectionSWR.data?.total ?? 0;
  const isCollectionListInit = collectionSWR.data !== undefined;
  // An empty Scheduled tab offers creation from its empty state; the header
  // button would only duplicate it.
  const showScheduledEmptyCreate =
    isScheduledCollection && canCreateTask && isCollectionListInit && collectionTasksTotal === 0;
  const collectionSelectionScope = [
    collection,
    isMineCollection ? myTaskScope : '',
    collectionPage,
    agentId ?? '',
    projectId ?? '',
  ].join(':');
  const myTaskViewOptions = useMemo(() => getMyTaskViewOptions(viewOptions), [viewOptions]);
  const filterKey = JSON.stringify(filter ?? null);
  useEffect(() => {
    setCollectionPage(1);
  }, [filterKey]);
  useEffect(() => {
    if (!isCollectionListInit) return;
    setCollectionPage((page) => clampCollectionPage(page, collectionTasksTotal));
  }, [isCollectionListInit, collectionTasksTotal]);
  const inlineCollapsed = useGlobalStore(systemStatusSelectors.taskCreateInlineCollapsed);
  const [showTaskAgentPanel, toggleTaskAgentPanel] = useGlobalStore((s) => [
    systemStatusSelectors.showTaskAgentPanel(s),
    s.toggleTaskAgentPanel,
  ]);
  const updateSystemStatus = useGlobalStore((s) => s.updateSystemStatus);
  const routeScope = agentId ? 'agent' : 'global';
  const setViewOptions = useCallback(
    (updater: (prev: TaskListViewOptions) => TaskListViewOptions) => {
      const normalized = normalizeTaskListViewOptions(updater(viewOptions));
      const next = {
        ...normalized,
        groupBy: normalized.groupBy === 'automationMode' ? 'status' : normalized.groupBy,
        subGroupBy: normalized.subGroupBy === 'automationMode' ? 'none' : normalized.subGroupBy,
      };
      updateSystemStatus(
        { taskListViewOptions: toStoredTaskListViewOptions(next) },
        'updateTaskListViewOptions',
      );
    },
    [updateSystemStatus, viewOptions],
  );

  const createActionBehavior = useMemo(
    () =>
      getTaskCreateActionBehavior({
        canCreateTask,
        inlineCollapsed,
        viewMode,
      }),
    [canCreateTask, inlineCollapsed, viewMode],
  );

  const handleCreateTask = useCallback(() => {
    // "My tasks" renders no inline entry to expand, so it always opens the modal.
    if (createActionBehavior.mode === 'inline' && !isMineCollection) {
      updateSystemStatus({ taskCreateInlineCollapsed: false }, 'expandTaskCreateInline');
      return;
    }

    if (!canCreateTask) return;
    createTaskModal({
      agentId,
      lockAssignee: !!agentId,
      projectId,
      // Docking would close the modal into an inline entry "My tasks" never renders.
      showInlineToggle: !isMineCollection,
      onCreated: (task) => {
        navigate(taskDetailPath(task.identifier, agentId ? task.agentId : undefined, task.name), {
          state: { taskListOrigin },
        });
      },
    });
  }, [
    agentId,
    canCreateTask,
    createActionBehavior.mode,
    isMineCollection,
    navigate,
    projectId,
    taskListOrigin,
    updateSystemStatus,
  ]);

  /** Opens the scheduled-task form, its schedule optionally prefilled (from a calendar day). */
  const openScheduledTaskModal = useCallback(
    (schedulePattern?: string) => {
      if (!canCreateTask) return;
      createTaskModal({
        agentId,
        lockAssignee: !!agentId,
        projectId,
        schedule: true,
        schedulePattern,
        // The scheduled tab has no inline entry to dock into.
        showInlineToggle: false,
        onCreated: (task) => {
          navigate(taskDetailPath(task.identifier, agentId ? task.agentId : undefined, task.name), {
            state: { taskListOrigin },
          });
        },
      });
    },
    [agentId, canCreateTask, navigate, projectId, taskListOrigin],
  );
  const handleCreateScheduledTask = useCallback(
    () => openScheduledTaskModal(),
    [openScheduledTaskModal],
  );

  const handleScheduledViewModeChange = useCallback(
    (mode: string) =>
      updateSystemStatus(
        { scheduledTaskView: mode === 'calendar' ? 'calendar' : 'list' },
        'updateScheduledTaskViewMode',
      ),
    [updateSystemStatus],
  );

  const handleClearFilter = useCallback(() => setFilter(() => undefined), [setFilter]);
  const handleFindChange = useCallback(
    (content: string) => setFilter((prev) => setTaskFilterContent(prev, content)),
    [setFilter],
  );
  const filterEmptyAction = hasFilter ? (
    <Button onClick={handleClearFilter}>{t('taskList.filter.clearAll')}</Button>
  ) : undefined;
  const filterEmptyDescription = hasFilter ? t('taskList.filter.empty') : undefined;

  const handleShowHiddenCompleted = useCallback(() => {
    setViewOptions((prev) => ({ ...prev, completedTasks: 'all' }));
  }, [setViewOptions]);

  const handleCollectionChange = useCallback(
    (value: string) => {
      const next = new URLSearchParams(searchParams);
      const param = taskCollectionParam(value as TaskCollection, {
        allowMine: showMineCollection,
      });
      if (param) {
        next.set('collection', param);
      } else {
        next.delete('collection');
      }
      // The sub-view only means something inside "My tasks".
      if (value !== 'mine') next.delete('scope');
      setCollectionPage(1);
      setSearchParams(next, { replace: true });
    },
    [searchParams, setSearchParams, showMineCollection],
  );

  const handleMyTaskScopeChange = useCallback(
    (value: string) => {
      const next = new URLSearchParams(searchParams);
      if (value === 'created') {
        next.set('scope', 'created');
      } else {
        next.delete('scope');
      }
      setCollectionPage(1);
      setSearchParams(next, { replace: true });
    },
    [searchParams, setSearchParams],
  );

  // A persisted copy paints at once and can be stale: show the refresh in the
  // header, like the sidebar's topic list, instead of letting it pass as current.
  const [isBoardRevalidating, setBoardRevalidating] = useState(false);
  const isRefreshing = resolveHeaderRefreshing({
    boardRevalidating: isBoardRevalidating,
    collectionRevalidating: collectionSWR.isRevalidating,
    isBoardView,
    isCalendarView,
    isEmptyHero,
    isMineBoard,
    isOrdinaryCollection,
    listRevalidating: isRevalidating,
  });

  const headerVisibility = getTaskPageHeaderVisibility({
    agentId,
    isEmptyHero: resolveHeaderEmptyHero({
      hasOnlyArchivedTasks,
      isEmptyHero,
      isOrdinaryCollection,
    }),
    isMobile,
    mobileSurface: isMobileSurface(),
    projectId,
  });
  // Find is a keyboard-first desktop entry; the narrow header keeps the filter menu's
  // "Content contains" for the same condition.
  const showFind = !isMobile && (headerVisibility.showViewOptions || hasFilter);

  // Only a project's task list stays on its own: it has no goals tab to switch to.
  const showGoalsAndTasksTabs = !!agentId || !projectId;
  // An agent's scheduled tasks are their own sidebar entry, not a tab beside goals.
  const isAgentScheduledPage = !!agentId && isScheduledCollection;
  const headerLeft = isAgentScheduledPage ? (
    <Text weight={600}>{t('taskList.scheduled.title')}</Text>
  ) : showGoalsAndTasksTabs ? (
    <Flexbox horizontal align={'center'} gap={8}>
      <AgentGoalsAndTasksTabs
        agentId={agentId}
        showMine={showMineCollection}
        view={collection}
        onTaskCollectionChange={handleCollectionChange}
      />
      {isMineCollection && (
        <TabsRoot size={'small'} value={myTaskScope} onValueChange={handleMyTaskScopeChange}>
          <TabsList>
            <TabsIndicator />
            <TabsTab value={'assigned'}>{t('taskList.mine.assigned')}</TabsTab>
            <TabsTab value={'created'}>{t('taskList.mine.created')}</TabsTab>
          </TabsList>
        </TabsRoot>
      )}
    </Flexbox>
  ) : (
    <Flexbox horizontal align={'center'} gap={8}>
      {headerVisibility.showBreadcrumb && <Breadcrumb />}
      <TabsRoot size={'small'} value={collection} onValueChange={handleCollectionChange}>
        <TabsList>
          <TabsIndicator />
          <TabsTab value={'tasks'}>{t('taskList.title')}</TabsTab>
          <TabsTab value={'scheduled'}>{t('taskList.scheduled.title')}</TabsTab>
        </TabsList>
      </TabsRoot>
    </Flexbox>
  );

  // The scheduled tab's table / calendar switch sits in the middle of the header
  // as tabs, not behind the view-options button: it is the only choice that tab
  // has. A phone gets no calendar, so it has nothing to switch.
  const showScheduledViewTabs =
    isScheduledCollection && headerVisibility.showViewOptions && !isMobile;
  const scheduledViewTabs = showScheduledViewTabs ? (
    <Flexbox horizontal align={'center'} justify={'center'}>
      <TabsRoot
        size={'small'}
        value={collectionView === 'calendar' ? 'calendar' : 'list'}
        onValueChange={handleScheduledViewModeChange}
      >
        <TabsList>
          <TabsIndicator />
          {SCHEDULED_TASK_VIEW_MODES.map((mode) => (
            <TabsTab key={mode} value={mode}>
              <Flexbox horizontal align={'center'} gap={6}>
                <Icon icon={mode === 'calendar' ? CalendarDays : LayoutList} />
                {t(mode === 'calendar' ? 'taskList.view.calendar' : 'taskList.view.list')}
              </Flexbox>
            </TabsTab>
          ))}
        </TabsList>
      </TabsRoot>
    </Flexbox>
  ) : undefined;

  return (
    <TaskListOriginContext value={taskListOrigin}>
      <Flexbox flex={1} height={'100%'}>
        <NavHeader
          styles={showGoalsAndTasksTabs ? undefined : { left: { gap: 8, paddingLeft: 4 } }}
          left={
            <Flexbox horizontal align={'center'} gap={8}>
              {headerLeft}
              {isRefreshing && <Spin size="small" variant="network" />}
            </Flexbox>
          }
          right={
            <Flexbox horizontal align={'center'} gap={4}>
              {showFind && <TaskListFind content={filter?.content} onChange={handleFindChange} />}
              {(headerVisibility.showViewOptions || hasFilter) && (
                <TaskFilterButton fields={filterFields} filter={filter} setFilter={setFilter} />
              )}
              {isOrdinaryCollection && !agentId && !projectId && <TaskListVisibilityFilter />}
              {isOrdinaryCollection && headerActions}
              {isOrdinaryCollection && (inlineCollapsed || !isListView) && (
                <ActionIcon
                  disabled={createActionBehavior.disabled}
                  icon={Plus}
                  size={headerActionSmallSize}
                  title={createActionBehavior.disabled ? reason : undefined}
                  onClick={handleCreateTask}
                />
              )}
              {isMineCollection && (
                <ActionIcon
                  aria-label={t('createTask.submit')}
                  disabled={!canCreateTask}
                  icon={Plus}
                  size={headerActionSmallSize}
                  title={canCreateTask ? t('createTask.submit') : reason}
                  onClick={handleCreateTask}
                />
              )}
              {isScheduledCollection && !showScheduledEmptyCreate && (
                <ActionIcon
                  disabled={!canCreateTask}
                  icon={Plus}
                  size={headerActionSmallSize}
                  title={canCreateTask ? t('createTask.submitScheduled') : reason}
                  onClick={handleCreateScheduledTask}
                />
              )}
              {/* The scheduled tab's only view choice is the header tabs above. */}
              {headerVisibility.showViewOptions && !isScheduledCollection && (
                <TasksGroupConfig
                  canGroupByProject={canGroupByProject}
                  options={viewOptions}
                  pinnedOptions={isMineCollection ? PAGINATED_COLLECTION_PINNED_OPTIONS : undefined}
                  setOptions={setViewOptions}
                />
              )}
              {headerVisibility.showTaskAgentPanelToggle && (
                <ToggleRightPanelButton
                  hideWhenExpanded
                  expand={showTaskAgentPanel}
                  onToggle={() => toggleTaskAgentPanel()}
                />
              )}
            </Flexbox>
          }
        >
          {scheduledViewTabs}
        </NavHeader>
        <TaskFilterBar
          fields={filterFields}
          filter={filter}
          hideContent={showFind}
          setFilter={setFilter}
        />
        {isCalendarView ? (
          <WideScreenContainer
            fullWidth
            gap={16}
            paddingBlock={16}
            paddingInline={16}
            wrapperStyle={{ flex: 1, overflowY: 'auto' }}
          >
            <TaskCalendar
              agentId={agentId}
              canCreate={canCreateTask}
              filter={filter}
              projectId={projectId}
              routeScope={routeScope}
              onCreateScheduled={openScheduledTaskModal}
            />
          </WideScreenContainer>
        ) : isMineBoard ? (
          <Flexbox flex={1} style={{ overflowX: 'auto', overflowY: 'hidden' }}>
            <KanbanBoard
              filter={filter}
              myTaskScope={myTaskScope}
              options={viewOptions}
              routeScope={routeScope}
              emptyDescription={
                filterEmptyDescription ??
                t(
                  myTaskScope === 'created'
                    ? 'taskList.mine.emptyCreated'
                    : 'taskList.mine.emptyAssigned',
                )
              }
              onRevalidatingChange={setBoardRevalidating}
            />
          </Flexbox>
        ) : !isOrdinaryCollection ? (
          <WideScreenContainer
            fullWidth
            gap={16}
            paddingBlock={16}
            paddingInline={16}
            wrapperStyle={{ flex: 1, overflowY: 'auto' }}
          >
            {isScheduledCollection ? (
              <ScheduledTaskTable
                collapseScope={taskListCollapseScopeKey(pageScope, 'scheduled')}
                data={isCollectionListInit || undefined}
                emptyDescription={filterEmptyDescription}
                error={collectionSWR.error}
                filter={filter}
                hideProject={!!projectId}
                routeScope={routeScope}
                selectionScope={collectionSelectionScope}
                tasks={collectionTasks}
                emptyAction={
                  filterEmptyAction ??
                  (showScheduledEmptyCreate ? (
                    <Button icon={Plus} onClick={handleCreateScheduledTask}>
                      {t('createTask.submitScheduled')}
                    </Button>
                  ) : undefined)
                }
                isLoading={
                  collectionSWR.isLoading || (!isCollectionListInit && !collectionSWR.error)
                }
                onRetry={() => collectionSWR.mutate()}
              />
            ) : (
              <TaskList
                collapseScope={taskListCollapseScopeKey(pageScope, `mine:${myTaskScope}`)}
                data={isCollectionListInit || undefined}
                emptyAction={filterEmptyAction}
                error={collectionSWR.error ?? projectListError}
                filter={filter}
                hideProject={!!projectId}
                items={collectionTasks}
                options={myTaskViewOptions}
                routeScope={routeScope}
                selectionScope={collectionSelectionScope}
                emptyDescription={
                  filterEmptyDescription ??
                  t(
                    myTaskScope === 'created'
                      ? 'taskList.mine.emptyCreated'
                      : 'taskList.mine.emptyAssigned',
                  )
                }
                isLoading={
                  collectionSWR.isLoading ||
                  isProjectListPending ||
                  (!isCollectionListInit && !collectionSWR.error)
                }
                onRetry={() => (projectListError ? retryProjects() : collectionSWR.mutate())}
              />
            )}
            {(collectionTasksTotal > COLLECTION_PAGE_SIZE || collectionPage > 1) && (
              <Flexbox horizontal justify={'center'} paddingBlock={8}>
                <Pagination
                  current={collectionPage}
                  pageSize={COLLECTION_PAGE_SIZE}
                  showSizeChanger={false}
                  total={collectionTasksTotal}
                  onChange={setCollectionPage}
                />
              </Flexbox>
            )}
          </WideScreenContainer>
        ) : isEmptyHero ? (
          <EmptyState agentId={agentId} projectId={projectId} />
        ) : isBoardView ? (
          <Flexbox flex={1} style={{ overflowX: 'auto', overflowY: 'hidden' }}>
            <KanbanBoard
              agentId={agentId}
              emptyDescription={filterEmptyDescription}
              filter={filter}
              options={viewOptions}
              projectId={projectId}
              routeScope={routeScope}
              onRevalidatingChange={setBoardRevalidating}
            />
          </Flexbox>
        ) : (
          <WideScreenContainer
            fullWidth
            gap={16}
            paddingBlock={16}
            paddingInline={16}
            wrapperStyle={{ flex: 1, overflowY: 'auto' }}
          >
            {!inlineCollapsed && (
              <CreateTaskInlineEntry
                agentId={agentId}
                lockAssignee={!!agentId}
                projectId={projectId}
              />
            )}
            <TaskList
              collapseScope={taskListCollapseScopeKey(pageScope, 'tasks')}
              createScope={groupCreateScope}
              data={isTaskListInit || undefined}
              emptyAction={filterEmptyAction}
              emptyDescription={filterEmptyDescription}
              error={error ?? projectListError}
              filter={filter}
              hideProject={!!projectId}
              isLoading={isLoading || isProjectListPending || (!isTaskListInit && !error)}
              options={viewOptions}
              queryKey={queryKey}
              routeScope={routeScope}
              onRetry={() => (projectListError ? retryProjects() : mutate())}
              onShowHiddenCompleted={handleShowHiddenCompleted}
            />
          </WideScreenContainer>
        )}
      </Flexbox>
    </TaskListOriginContext>
  );
});

export default AgentTasksPage;
