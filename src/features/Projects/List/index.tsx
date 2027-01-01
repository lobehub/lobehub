'use client';

import { agentDisplayName } from '@lobechat/types';
import { Github } from '@lobehub/icons';
import {
  ActionIcon,
  Button,
  Center,
  ContextMenuTrigger,
  type DropdownItem,
  DropdownMenu,
  Empty,
  Flexbox,
  Icon,
  SearchBar,
  Segmented,
  Text,
  Tooltip,
} from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import dayjs from 'dayjs';
import {
  ArrowDownIcon,
  ChevronDownIcon,
  FolderClosedIcon,
  GripVerticalIcon,
  ListIcon,
  type LucideIcon,
  MoreHorizontalIcon,
  PlusIcon,
  SearchXIcon,
  StarIcon,
} from 'lucide-react';
import { Fragment, memo, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useActiveWorkspaceId } from '@/business/client/hooks/useActiveWorkspaceId';
import AgentAvatar from '@/components/AgentAvatar';
import AsyncError from '@/components/AsyncError';
import { PROJECT_STATUS_VISUALS, resolveProjectStatus } from '@/components/ExecutionStatus';
import { ICON_SIZE } from '@/const/iconSize';
import AssigneeAvatar from '@/features/AgentTasks/features/AssigneeAvatar';
import { useAgentDisplayMeta } from '@/features/AgentTasks/shared/useAgentDisplayMeta';
import { useFavoriteToggle } from '@/features/Favorites';
import NavHeader from '@/features/NavHeader';
import SkeletonList from '@/features/NavPanel/components/SkeletonList';
import { openCreateProjectFromGithubModal } from '@/features/Projects/CreateFromGithub';
import { openCreateProjectModal } from '@/features/Projects/CreateProjectModal';
import ProjectAvatar from '@/features/Projects/ProjectAvatar';
import { useCanManageProject } from '@/features/Projects/useCanManageProject';
import TopicCreatorAvatar from '@/features/TopicCreatorAvatar';
import WideScreenContainer from '@/features/WideScreenContainer';
import WorkspaceLink from '@/features/Workspace/WorkspaceLink';
import { useGlobalStore } from '@/store/global';
import type { ProjectListSortBy, ProjectListViewMode } from '@/store/global/initialState';
import { systemStatusSelectors } from '@/store/global/selectors';
import { useLoadedProjectList, useProjectOverviewsLoaded, useProjectStore } from '@/store/project';
import type { ProjectListItem } from '@/store/project/store';
import { sx } from '@/styles/sx';
import { isMobileSurface } from '@/utils/mobileSurface';

import { projectFavoriteTarget } from '../projectFavorite';
import { resolveProjectListState } from '../projectListState';
import { resolveOverviewStatus } from './FolderCard/folderSheet';
import { FolderGrid, FolderGridSkeleton } from './FolderGrid';
import { projectRowMarker } from './markers.stylex';
import SortableProjectRows from './SortableProjectRows';
import { sortProjects } from './sortProjects';
import { useProjectMenuItems } from './useProjectMenuItems';

const SORT_BYS: ProjectListSortBy[] = ['manual', 'createdAt', 'updatedAt'];
const VIEW_MODES: { icon: LucideIcon; mode: ProjectListViewMode }[] = [
  { icon: FolderClosedIcon, mode: 'folder' },
  { icon: ListIcon, mode: 'list' },
];

/** Width of the trailing action cluster, shared by the column header so the time column lines up. */
const ACTIONS_WIDTH = 28;
const OWNER_WIDTH = 180;
const TIME_WIDTH = 120;
/**
 * Below this list width (phones, a squeezed pane) the owner column keeps only its
 * avatars and the time column narrows, so the name keeps most of the row.
 */
const NARROW = '@container project-list (width < 600px)';
const NARROW_OWNER_WIDTH = 48;
const NARROW_TIME_WIDTH = 76;

const styles = stylex.create({
  actions: {
    display: 'flex',
    flex: 'none',
    gap: 4,
    alignItems: 'center',
    justifyContent: 'flex-end',
    width: ACTIONS_WIDTH,
  },
  action: {
    opacity: {
      'default': 0.45,
      '@media (hover: none)': 1,
      [stylex.when.ancestor(':hover', projectRowMarker)]: 1,
      [stylex.when.ancestor(':focus-within', projectRowMarker)]: 1,
    },
    transitionProperty: 'opacity',
    transitionDuration: cssVar.motionDurationFast,
  },
  list: {
    containerName: 'project-list',
    containerType: 'inline-size',
  },
  secondary: {
    display: { default: null, [NARROW]: 'none' },
  },
  header: {
    gap: { default: null, [NARROW]: '8px !important' },
    paddingBlockStart: 0,
    paddingBlockEnd: 10,
    paddingInline: { default: 12, [NARROW]: 8 },
    borderBlockEndWidth: 1,
    borderBlockEndStyle: 'solid',
    borderBlockEndColor: cssVar.colorBorderSecondary,
    color: cssVar.colorTextTertiary,
  },
  headerActions: {
    flex: 'none',
    width: ACTIONS_WIDTH,
  },
  headerOwner: {
    flex: 'none',
    width: { default: OWNER_WIDTH, [NARROW]: NARROW_OWNER_WIDTH },
  },
  headerTime: {
    flex: 'none',
    width: { default: TIME_WIDTH, [NARROW]: NARROW_TIME_WIDTH },
  },
  link: {
    display: 'flex',
    flex: '1',
    gap: { default: 14, [NARROW]: 10 },
    alignItems: 'center',
    minWidth: 0,
    color: 'inherit',
  },
  grip: {
    position: 'absolute',
    insetBlockStart: '50%',
    insetInlineStart: -20,
    transform: 'translateY(-50%)',
    display: { 'default': 'flex', '@media (hover: none)': 'none', [NARROW]: 'none' },
    color: cssVar.colorTextQuaternary,
    opacity: {
      default: 0,
      [stylex.when.ancestor(':hover', projectRowMarker)]: 1,
    },
    transitionProperty: 'opacity',
    transitionDuration: cssVar.motionDurationFast,
  },
  owner: {
    display: 'flex',
    flex: 'none',
    gap: 8,
    alignItems: 'center',
    width: { default: OWNER_WIDTH, [NARROW]: NARROW_OWNER_WIDTH },
    minWidth: 0,
  },
  ownerAvatars: {
    display: 'flex',
    flex: 'none',
    gap: 4,
    alignItems: 'center',
  },
  star: {
    display: { 'default': 'inline-flex', '@media (hover: none)': 'none' },
    flex: 'none',
    opacity: {
      default: 0,
      [stylex.when.ancestor(':hover', projectRowMarker)]: 1,
      [stylex.when.ancestor(':focus-within', projectRowMarker)]: 1,
    },
    transitionProperty: 'opacity',
    transitionDuration: cssVar.motionDurationFast,
  },
  // A favorited star stays visible, also without hover.
  starFavorite: {
    display: 'inline-flex',
    opacity: 1,
  },
  row: {
    position: 'relative',
    gap: { default: null, [NARROW]: '8px !important' },
    minHeight: 60,
    paddingInline: { default: 12, [NARROW]: 8 },
    borderBlockEndWidth: 1,
    borderBlockEndStyle: 'solid',
    borderBlockEndColor: cssVar.colorBorderSecondary,
    color: 'inherit',
    backgroundColor: { 'default': null, ':hover': cssVar.colorFillQuaternary },
    backgroundImage: { 'default': null, ':hover': 'none' },
    transitionProperty: 'background',
    transitionDuration: cssVar.motionDurationFast,
  },
  sortTrigger: {
    cursor: 'pointer',
    overflow: 'hidden',
    maxWidth: '100%',
    display: 'inline-flex',
    gap: 4,
    alignItems: 'center',
    padding: 0,
    borderWidth: 0,
    borderStyle: 'none',
    borderColor: 'currentcolor',
    font: 'inherit',
    color: { 'default': 'inherit', ':hover': cssVar.colorText },
    backgroundColor: 'transparent',
    backgroundImage: 'none',
  },
  time: {
    flex: 'none',
    overflow: 'hidden',
    width: { default: TIME_WIDTH, [NARROW]: NARROW_TIME_WIDTH },
    color: cssVar.colorTextTertiary,
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
});

/**
 * Who answers for the project: its main agent, named, and in a team space also the
 * member who owns it.
 */
const ProjectOwnerCell = memo<{ project: ProjectListItem; showMember: boolean }>(
  ({ project, showMember }) => {
    const { coordinatorAgent } = project;
    const joinedLabel = coordinatorAgent ? agentDisplayName(coordinatorAgent) : undefined;
    // Rows without a joined name (a cleared main agent, which resolves to LobeAI, or a row
    // inserted from a create response) name their agent the way their avatar resolves it.
    const fallbackMeta = useAgentDisplayMeta(joinedLabel ? undefined : project.coordinatorAgentId);
    const label = joinedLabel || fallbackMeta?.title;

    return (
      <span {...stylex.props(styles.owner)}>
        <span {...stylex.props(styles.ownerAvatars)}>
          {showMember && <TopicCreatorAvatar size={22} userId={project.userId} />}
          {coordinatorAgent && joinedLabel ? (
            <AgentAvatar
              agentId={project.coordinatorAgentId}
              avatar={coordinatorAgent.avatar}
              background={coordinatorAgent.backgroundColor || cssVar.colorBgContainer}
              name={label}
              shape={'circle'}
              size={22}
              variant={'outlined'}
            />
          ) : (
            <AssigneeAvatar tooltip agentId={project.coordinatorAgentId} size={22} />
          )}
        </span>
        {label && (
          <Text
            ellipsis
            className={stylex.props(styles.secondary).className}
            fontSize={13}
            style={{ color: cssVar.colorTextSecondary }}
          >
            {label}
          </Text>
        )}
      </span>
    );
  },
);

ProjectOwnerCell.displayName = 'ProjectOwnerCell';

/** Stop a click on a row action from following the row link around it. */
const stopRowNavigation = (event: { preventDefault: () => void; stopPropagation: () => void }) => {
  event.preventDefault();
  event.stopPropagation();
};

/**
 * Row star. Unlike `FavoriteButton` it does not take the favorite hotkey: the
 * hotkey toggles the open page, not one row in a list.
 */
const ProjectFavoriteStar = memo<{ project: ProjectListItem }>(({ project }) => {
  const { t } = useTranslation('common');
  const { isFavorite, isReady, toggle } = useFavoriteToggle(projectFavoriteTarget(project));
  const label = t(isFavorite ? 'favorite.remove' : 'favorite.add');

  return (
    // Shown beside the name on hover; a favorited star stays visible so the row shows
    // it is pinned. It sits inside the row link, so its click must not open the project.
    <span
      data-row-action
      data-favorite={isFavorite}
      {...sx(styles.star, isFavorite && styles.starFavorite, 'project-row-action')}
      onClick={stopRowNavigation}
    >
      <ActionIcon
        aria-label={label}
        aria-pressed={isFavorite}
        color={isFavorite ? cssVar.colorWarning : undefined}
        disabled={!isReady}
        fill={isFavorite ? cssVar.colorWarning : 'none'}
        icon={StarIcon}
        size={'small'}
        title={label}
        onClick={() => void toggle()}
      />
    </span>
  );
});

ProjectFavoriteStar.displayName = 'ProjectFavoriteStar';

interface ProjectRowProps {
  /** The row can be dragged into the custom order; a grip shows on hover. */
  draggable: boolean;
  project: ProjectListItem;
  /** Team spaces also show the member who owns each project. */
  showMember: boolean;
  timeField: 'createdAt' | 'updatedAt';
}

const ProjectRow = memo<ProjectRowProps>(({ draggable, project, showMember, timeField }) => {
  const { t } = useTranslation(['project', 'common']);
  const { deleting, menuItems } = useProjectMenuItems(project);
  const status = resolveProjectStatus(project.status);
  const statusVisual = PROJECT_STATUS_VISUALS[status];
  const time = project[timeField];

  const row = (
    <Flexbox
      horizontal
      align={'center'}
      className={stylex.props(styles.row, projectRowMarker).className}
      gap={12}
    >
      {draggable && (
        <Tooltip title={t('list.dragToReorder')}>
          <span aria-hidden {...sx(styles.grip, 'project-row-grip')}>
            <Icon icon={GripVerticalIcon} size={ICON_SIZE.sm} />
          </span>
        </Tooltip>
      )}
      <WorkspaceLink {...stylex.props(styles.link)} to={`/project/${project.slug ?? project.id}`}>
        <ProjectAvatar avatar={project.avatar} id={project.id} name={project.name} size={24} />
        <Flexbox horizontal align={'center'} flex={1} gap={8} style={{ minWidth: 0 }}>
          <Text ellipsis fontSize={15} weight={500}>
            {project.name}
          </Text>
          {/* Backlog is where every project starts; only a status that moved is worth a mark. */}
          {status !== 'backlog' && (
            <Tooltip title={t(`acceptance.status.${status}`)}>
              <Icon color={statusVisual.color} icon={statusVisual.icon} size={ICON_SIZE.sm} />
            </Tooltip>
          )}
          <ProjectFavoriteStar project={project} />
        </Flexbox>
        <ProjectOwnerCell project={project} showMember={showMember} />
        <Text
          className={stylex.props(styles.time).className}
          fontSize={13}
          title={dayjs(time).format('YYYY-MM-DD HH:mm')}
        >
          {dayjs(time).fromNow()}
        </Text>
      </WorkspaceLink>
      <span {...stylex.props(styles.actions)}>
        <span
          data-row-action
          {...sx(styles.action, 'project-row-action')}
          onClick={stopRowNavigation}
        >
          <DropdownMenu items={menuItems} placement={'bottomRight'}>
            <ActionIcon
              icon={MoreHorizontalIcon}
              loading={deleting}
              size={'small'}
              title={t('list.moreActions')}
            />
          </DropdownMenu>
        </span>
      </span>
    </Flexbox>
  );

  return <ContextMenuTrigger items={menuItems}>{row}</ContextMenuTrigger>;
});

ProjectRow.displayName = 'ProjectRow';

const ProjectListPage = memo(() => {
  const { t } = useTranslation('project');
  const mobile = isMobileSurface();
  const activeWorkspaceId = useActiveWorkspaceId();
  const [keyword, setKeyword] = useState('');
  const projects = useLoadedProjectList();
  const { error, isHydrated, isValidating, revalidate } = useProjectStore(
    (s) => s.useFetchProjectList,
  )();
  const listState = resolveProjectListState({ error, isHydrated, isValidating, projects });
  const sortBy = useGlobalStore(systemStatusSelectors.projectListSortBy);
  const viewMode = useGlobalStore(systemStatusSelectors.projectListViewMode);
  // Cards draw recent tasks and members, which the light list row never needs.
  const overviewSync = useProjectStore((s) => s.useFetchProjectOverviews)(viewMode === 'folder');
  const overviewsLoaded = useProjectOverviewsLoaded();
  const overviewStatus = resolveOverviewStatus({
    error: overviewSync.error,
    loaded: overviewsLoaded,
  });
  const updateSystemStatus = useGlobalStore((s) => s.updateSystemStatus);
  // The custom order is shared by the workspace, so only editors may change it.
  const canManage = useCanManageProject();
  const normalizedKeyword = keyword.trim().toLocaleLowerCase();

  const filteredProjects = useMemo(() => {
    if (!projects) return [];
    const sorted = sortProjects(projects, sortBy);
    return normalizedKeyword
      ? sorted.filter((project) =>
          [project.name, project.identifier, project.description]
            .filter(Boolean)
            .some((value) => value!.toLocaleLowerCase().includes(normalizedKeyword)),
        )
      : sorted;
  }, [normalizedKeyword, projects, sortBy]);

  const sortMenuItems = SORT_BYS.map((by) => ({
    checked: sortBy === by,
    key: by,
    label: t(`sidebar.sort.${by}`),
    onCheckedChange: () => updateSystemStatus({ projectListSortBy: by }),
    type: 'checkbox' as const,
  }));

  const viewOptions = VIEW_MODES.map(({ icon, mode }) => ({
    icon: <Icon icon={icon} />,
    title: t(`list.view.${mode}`),
    value: mode,
  }));

  const createMenuItems = useMemo<DropdownItem[]>(
    () => [
      {
        icon: PlusIcon,
        key: 'blank',
        label: t('create.blank'),
        onClick: () => openCreateProjectModal(),
      },
      {
        // A filled brand mark: as a component, the menu's Icon wrapper would paint it with
        // `fill: transparent` (stroke-icon styling) and leave the slot empty.
        icon: <Github aria-hidden size="1em" />,
        key: 'github',
        label: t('create.fromGithub'),
        onClick: () => openCreateProjectFromGithubModal(),
      },
    ],
    [t],
  );

  // A drop inside search results would reorder only the matches, so dragging
  // waits for the full list.
  const draggable = sortBy === 'manual' && canManage && !normalizedKeyword;

  const timeField = sortBy === 'createdAt' ? 'createdAt' : 'updatedAt';
  const showMember = !!activeWorkspaceId;
  const renderRow = (project: ProjectListItem) => (
    <ProjectRow
      draggable={draggable}
      project={project}
      showMember={showMember}
      timeField={timeField}
    />
  );

  const title = (
    <Text fontSize={mobile ? undefined : 28} weight={mobile ? 500 : 650}>
      {t('list.title')}
    </Text>
  );

  return (
    <Flexbox flex={1} height={'100%'}>
      {/* On desktop the page carries its own large title; mobile keeps it in the bar. */}
      <NavHeader
        left={mobile ? <span style={{ paddingInlineStart: 4 }}>{title}</span> : undefined}
      />
      <WideScreenContainer
        fullWidth
        gap={mobile ? 16 : 28}
        paddingBlock={mobile ? 16 : '40px 48px'}
        paddingInline={mobile ? 16 : 'clamp(16px, 4vw, 48px)'}
        style={{ maxWidth: 1280 }}
        wrapperStyle={{ flex: 1, overflowY: 'auto' }}
      >
        <Flexbox horizontal align={'center'} gap={12} justify={'space-between'} wrap={'wrap'}>
          {!mobile && title}
          <Flexbox
            horizontal
            align={'center'}
            flex={'1 1 auto'}
            gap={10}
            justify={'flex-end'}
            style={{ minWidth: 0 }}
          >
            <Segmented<ProjectListViewMode>
              aria-label={t('list.view.title')}
              options={viewOptions}
              value={viewMode}
              onChange={(mode) => updateSystemStatus({ projectListViewMode: mode })}
            />
            <SearchBar
              allowClear
              placeholder={t('list.searchPlaceholder')}
              // Fixed width on wide screens; only shrinks when the row is tight.
              style={{ flex: '0 1 280px', minWidth: 0 }}
              value={keyword}
              onChange={(event) => setKeyword(event.target.value)}
            />
            <DropdownMenu items={createMenuItems} placement={'bottomRight'}>
              <Button icon={PlusIcon} shape={'round'} type={'primary'}>
                {t('create.action')}
              </Button>
            </DropdownMenu>
          </Flexbox>
        </Flexbox>
        {listState === 'error' ? (
          <AsyncError error={error} onRetry={() => revalidate()} />
        ) : listState === 'loading' ? (
          viewMode === 'folder' ? (
            <FolderGridSkeleton />
          ) : (
            <SkeletonList rows={8} />
          )
        ) : filteredProjects.length === 0 ? (
          <Center flex={1} padding={48}>
            <Empty
              description={keyword.trim() ? t('list.searchEmpty') : t('list.emptyDescription')}
              icon={keyword.trim() ? SearchXIcon : FolderClosedIcon}
              action={
                // A search miss is fixed by changing the search; an empty list by creating one.
                keyword.trim() ? undefined : (
                  <DropdownMenu items={createMenuItems} placement={'bottom'}>
                    <Button icon={PlusIcon} shape={'round'} type={'primary'}>
                      {t('create.action')}
                    </Button>
                  </DropdownMenu>
                )
              }
            />
          </Center>
        ) : viewMode === 'folder' ? (
          <Flexbox gap={16}>
            <Flexbox horizontal justify={'flex-end'}>
              <DropdownMenu items={sortMenuItems} placement={'bottomRight'}>
                <Button icon={ChevronDownIcon} iconPosition={'end'} size={'small'} type={'text'}>
                  {t(`sidebar.sort.${sortBy}`)}
                </Button>
              </DropdownMenu>
            </Flexbox>
            {overviewStatus === 'failed' && (
              // The cards stay usable; only their conversations and tasks are missing.
              <AsyncError
                error={overviewSync.error}
                title={t('list.folder.overviewError')}
                variant={'inline'}
                onRetry={() => overviewSync.revalidate()}
              />
            )}
            <FolderGrid
              createMenuItems={createMenuItems}
              draggable={draggable}
              overviewStatus={overviewStatus}
              projects={filteredProjects}
            />
          </Flexbox>
        ) : (
          <Flexbox className={stylex.props(styles.list).className}>
            <Flexbox
              horizontal
              align={'center'}
              className={stylex.props(styles.header).className}
              gap={12}
            >
              <Text fontSize={13} style={{ color: 'inherit', flex: 1 }}>
                {t('list.column.name')}
              </Text>
              <Text
                className={stylex.props(styles.headerOwner).className}
                fontSize={13}
                style={{ color: 'inherit' }}
              >
                {t('list.column.owner')}
              </Text>
              <span {...stylex.props(styles.headerTime)}>
                <DropdownMenu items={sortMenuItems} placement={'bottomLeft'}>
                  <button
                    title={t('sidebar.sort.title')}
                    type={'button'}
                    {...stylex.props(styles.sortTrigger)}
                  >
                    <Text ellipsis fontSize={13} style={{ color: 'inherit' }}>
                      {t(`list.column.${sortBy}`)}
                    </Text>
                    <Icon
                      icon={sortBy === 'manual' ? ChevronDownIcon : ArrowDownIcon}
                      size={ICON_SIZE.xs}
                    />
                  </button>
                </DropdownMenu>
              </span>
              <span {...stylex.props(styles.headerActions)} />
            </Flexbox>
            {draggable ? (
              <SortableProjectRows projects={filteredProjects} renderRow={renderRow} />
            ) : (
              filteredProjects.map((project) => (
                <Fragment key={project.id}>{renderRow(project)}</Fragment>
              ))
            )}
          </Flexbox>
        )}
      </WideScreenContainer>
    </Flexbox>
  );
});

ProjectListPage.displayName = 'ProjectListPage';

export default ProjectListPage;
