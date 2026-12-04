'use client';

import type { ProjectFileIndexEntry } from '@lobechat/electron-client-ipc';
import {
  ActionIcon,
  Button,
  Center,
  DropdownMenu,
  Empty,
  Flexbox,
  Icon,
  Input,
  stopPropagation,
} from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import type { GitStatusEntry } from '@pierre/trees';
import * as stylex from '@stylexjs/stylex';
import {
  BoxIcon,
  CloudIcon,
  CloudOffIcon,
  EllipsisIcon,
  FileIcon,
  FilePlusIcon,
  FileWarningIcon,
  FolderPlusIcon,
  FolderTreeIcon,
  FoldVerticalIcon,
  GitCompareArrowsIcon,
  LoaderCircleIcon,
  MonitorOffIcon,
  RotateCwIcon,
  SearchIcon,
  TimerOffIcon,
  XIcon,
} from 'lucide-react';
import { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useInRouterContext } from 'react-router';

import { SkeletonList } from '@/components/Skeleton/NavPanel/List';
import { buildAgentProfileTabPath } from '@/features/AgentProfileTabs/tabOptions';
import type { ExplorerTreeNode } from '@/features/ExplorerTree';
import { ExplorerTree, getExplorerTreeStyleVars } from '@/features/ExplorerTree';
import type { ExplorerTreeHandle } from '@/features/ExplorerTree/types';
import { useManagedDeviceActivity } from '@/features/WorkingDirectory/sources/useManagedDeviceActivity';
import { useManagedDeviceWake } from '@/features/WorkingDirectory/sources/useManagedDeviceWake';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { useClientDataSWR } from '@/libs/swr';
import { projectFileService } from '@/services/projectFile';
import { useAgentStore } from '@/store/agent';
import { useDeviceList } from '@/store/device/useDeviceList';
import { useGlobalStore } from '@/store/global';
import { isPersistedPartialIndex } from '@/store/projectFile';
import { useDensityTokens } from '@/styles/density';
import { densityTokens, sidebarRow } from '@/styles/density.stylex';

import { filterProjectFileEntries, mergeMissingDeletedEntries } from './fileFilter';
import { resolveFilesEmptyState, resolveFilesFooterNotice } from './filesDeviceState';
import { FILE_TREE_UNSAFE_CSS } from './fileTreeStyle';
import { isExcludedProjectFileEntry } from './fileVisibility';
import { getAncestorIds, getParentRelativePath, PROJECT_ROOT_NODE_ID } from './treePaths';
import { useCollapsedDirectoryChildren } from './useCollapsedDirectoryChildren';
import { useFilesTreeSources } from './useFilesTreeSources';
import { useFileTreeActions } from './useFileTreeActions';
import { buildGitStatusEntries } from './useGitWorkingTreeFiles';

interface FilesProps {
  /**
   * Target device the working directory lives on. Undefined for local desktop;
   * set for a remote / web-bound device so the tree + git status route through
   * the device RPCs. OS-level actions (open in app / reveal in Finder) are
   * hidden for remote — there's no local filesystem to act on.
   */
  deviceId?: string;
  /**
   * The topic's temporary sandbox rather than its folder on the drive: read
   * live from the conversation's session, and gone once it is recycled.
   */
  sandboxEphemeral?: boolean;
  /**
   * Serves the tree from a sandbox INSTANCE, with no conversation involved —
   * the environment panel browsing an instance nobody is talking to.
   */
  sandboxInstanceId?: string;
  /**
   * Serves the tree from the cloud sandbox's workspace instead of a machine.
   * The topic names the warm session the read goes through; it is not a scope.
   */
  sandboxTopicId?: string;
  workingDirectory: string;
}

const styles = stylex.create({
  tree: {
    '--trees-bg-override': 'transparent',
    '--trees-border-color-override': 'transparent',
    '--trees-selected-bg-override': cssVar.colorFillSecondary,
    '--trees-selected-fg-override': cssVar.colorText,
    '--trees-bg-muted-override': cssVar.colorFillTertiary,
    '--trees-fg-override': cssVar.colorTextSecondary,
    '--trees-fg-muted-override': cssVar.colorTextSecondary,
    '--trees-accent-override': cssVar.colorPrimary,
    '--trees-padding-inline-override': sidebarRow.paneInline,
    '--trees-item-margin-x-override': '0px',
    '--trees-item-padding-x-override': sidebarRow.paddingInline,
    '--trees-item-row-gap-override': sidebarRow.gap,
    '--trees-font-size-override': sidebarRow.textFontSize,
    '--trees-border-radius-override': sidebarRow.radius,
    'flex': '1',
    'minHeight': '0',
    'paddingBlockStart': sidebarRow.paneBlockStart,
  },
  subheader: {
    display: 'flex',
    flexShrink: 0,
    gap: '4px',
    alignItems: 'center',
    height: sidebarRow.toolbarHeight,
    paddingInlineStart: sidebarRow.toolbarPaddingInlineStart,
    paddingInlineEnd: sidebarRow.toolbarPaddingInlineEnd,
  },
  search: { flex: '1', minWidth: '0' },
  skeleton: {
    paddingBlockStart: sidebarRow.paneBlockStart,
    paddingBlockEnd: sidebarRow.paneBlockEnd,
    paddingInline: sidebarRow.paneInline,
  },
  truncated: {
    flexShrink: 0,
    paddingBlock: '4px',
    paddingInline: densityTokens['--lobe-density-content-gap'],
    borderBlockStartWidth: '1px',
    borderBlockStartStyle: 'solid',
    borderBlockStartColor: cssVar.colorBorderSecondary,
    fontSize: '11px',
    color: cssVar.colorTextTertiary,
  },
  statusBar: {
    display: 'flex',
    flexShrink: 0,
    gap: '8px',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingBlock: '6px',
    paddingInline: densityTokens['--lobe-density-content-gap'],
    borderBlockStartWidth: '1px',
    borderBlockStartStyle: 'solid',
    borderBlockStartColor: cssVar.colorBorderSecondary,
    backgroundColor: cssVar.colorFillQuaternary,
    backgroundImage: 'none',
    fontSize: '12px',
    color: cssVar.colorTextSecondary,
  },
  statusLabel: {
    overflow: 'hidden',
    display: 'flex',
    flex: '1',
    gap: '6px',
    alignItems: 'center',
    minWidth: '0',
  },
  statusLabelText: {
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
});

const FILE_SEARCH_DEBOUNCE_MS = 180;
const PROJECT_FILE_TREE_SEARCH_LIMIT = 200;

type FileViewMode = 'project' | 'changes';

const NO_DIRTY_FILE_PATHS: Set<string> = new Set();

const getProjectRootName = (root: string) => {
  const normalizedRoot = root.replace(/[\\/]+$/, '');
  return normalizedRoot.split(/[\\/]/).pop() || root;
};

const buildTreeNodes = (
  entries: ProjectFileIndexEntry[],
  rootName: string,
): ExplorerTreeNode<ProjectFileIndexEntry>[] => {
  // The index gives every file plus the chain of containing directories, each
  // with a unique relativePath (directories end with "/"). Use that string as
  // the stable node id and derive parentId from the path itself.
  const ids = new Set(entries.map((entry) => entry.relativePath));
  return [
    {
      id: PROJECT_ROOT_NODE_ID,
      isFolder: true,
      name: rootName,
      parentId: null,
    },
    ...entries.map((entry) => {
      const parentRel = getParentRelativePath(entry.relativePath);
      const parentId = parentRel && ids.has(parentRel) ? parentRel : PROJECT_ROOT_NODE_ID;
      return {
        data: entry,
        id: entry.relativePath,
        isFolder: entry.isDirectory,
        name: entry.name,
        parentId,
      };
    }),
  ];
};

const buildIgnoredGitStatusEntries = (entries: ProjectFileIndexEntry[]): GitStatusEntry[] =>
  entries
    .filter((entry) => entry.gitIgnored)
    .map((entry) => ({ path: entry.relativePath, status: 'ignored' }));

const prefixGitStatusPaths = (entries: GitStatusEntry[], rootName: string): GitStatusEntry[] =>
  entries.map((entry) => ({ ...entry, path: `${rootName}/${entry.path}` }));

interface FilesSearchBarProps {
  onClose: () => void;
  onDebouncedChange: (query: string) => void;
}

// Keystrokes stay local to this component: only the debounced query reaches
// the tree host, so typing never re-renders the ExplorerTree subtree.
const FilesSearchBar = memo<FilesSearchBarProps>(({ onClose, onDebouncedChange }) => {
  const { t } = useTranslation('chat');
  const [searchQuery, setSearchQuery] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => onDebouncedChange(searchQuery), FILE_SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [onDebouncedChange, searchQuery]);

  return (
    <Input
      placeholder={t('workingPanel.files.searchPlaceholder')}
      prefix={<Icon icon={SearchIcon} size={13} />}
      ref={inputRef}
      size={'small'}
      style={{ width: '100%' }}
      value={searchQuery}
      suffix={
        <ActionIcon
          icon={XIcon}
          size={12}
          onClick={() => {
            if (searchQuery) setSearchQuery('');
            else onClose();
          }}
        />
      }
      onChange={(e) => setSearchQuery(e.target.value)}
      onKeyDown={(event) => {
        stopPropagation(event);
        if (event.key !== 'Escape') return;
        setSearchQuery('');
        onDebouncedChange('');
        onClose();
      }}
    />
  );
});

FilesSearchBar.displayName = 'FilesSearchBar';

const SandboxExpiredCloudAction = () => {
  const { t } = useTranslation('chat');
  const navigate = useWorkspaceAwareNavigate();
  const activeAgentId = useAgentStore((s) => s.activeAgentId);

  return (
    <Button
      icon={<Icon icon={CloudIcon} size={14} />}
      variant={'primary'}
      onClick={() =>
        navigate(
          activeAgentId
            ? buildAgentProfileTabPath(activeAgentId, 'environment')
            : '/settings/devices',
        )
      }
    >
      {t('workingPanel.files.sandbox.switchToCloud')}
    </Button>
  );
};

const CloudWakeUpgradeAction = ({
  size = 'small',
  variant = 'primary',
}: {
  size?: 'small';
  variant?: 'outline' | 'primary';
}) => {
  const { t } = useTranslation('chat');
  const navigate = useWorkspaceAwareNavigate();

  return (
    <Button size={size} variant={variant} onClick={() => navigate('/settings/usage')}>
      {t('heteroAgent.executionTarget.wakeUpgradeAction')}
    </Button>
  );
};

const Files = memo<FilesProps>(
  ({ deviceId, sandboxEphemeral, sandboxInstanceId, sandboxTopicId, workingDirectory }) => {
    const { t } = useTranslation('chat');
    const inRouter = useInRouterContext();
    // Nothing here runs on this machine's filesystem: a remote device and the
    // sandbox both answer over the network, and neither can be handed to Electron
    // to reveal in a file manager.
    const isSandbox = !!sandboxTopicId || !!sandboxInstanceId;
    const {
      git: { data: gitFiles, error: gitError, mutate: revalidateGit },
      project: { data, error, isLoading, isValidating, mutate: revalidateProject },
    } = useFilesTreeSources(deviceId, workingDirectory, {
      ephemeral: sandboxEphemeral,
      instanceId: sandboxInstanceId,
      topicId: sandboxTopicId,
    });
    const { data: devices, isConfirmed: deviceConfirmed } = useDeviceList();
    const device = deviceId ? devices?.find((item) => item.deviceId === deviceId) : undefined;
    const wake = useManagedDeviceWake(deviceId && !isSandbox ? deviceId : '', { autoWake: false });
    const { reportActivity } = useManagedDeviceActivity(
      deviceId && !isSandbox ? deviceId : undefined,
    );
    const wasDeviceOnlineRef = useRef<boolean | undefined>(device?.online);

    useEffect(() => {
      const wasOnline = wasDeviceOnlineRef.current;
      wasDeviceOnlineRef.current = device?.online;
      if (wasOnline === false && device?.online === true) {
        void revalidateProject();
        void revalidateGit();
      }
    }, [device?.online, revalidateGit, revalidateProject]);
    const density = useDensityTokens();
    const projectSource = data?.source;
    const projectRoot = data?.root ?? workingDirectory;

    const entries = useMemo(() => data?.entries ?? [], [data]);
    const [viewMode, setViewMode] = useState<FileViewMode>('project');
    const [hideIgnored, setHideIgnored] = useState(false);
    const [searchExpanded, setSearchExpanded] = useState(false);
    const [debouncedQuery, setDebouncedQuery] = useState('');
    const [expandedIds, setExpandedIds] = useState<string[]>([]);
    const projectRootName = getProjectRootName(projectRoot);
    const normalizedDebouncedQuery = debouncedQuery.trim();
    const isFiltering = normalizedDebouncedQuery.length > 0;
    // The buttons flip on `viewMode` at once; the tree, which a view change
    // rebuilds from scratch, follows in a deferred render so the click never
    // waits on it.
    const changedOnly = useDeferredValue(viewMode) === 'changes';
    const hasDisplayFilter = isFiltering || changedOnly || hideIgnored;
    const workingTreeGitStatus = useMemo(() => buildGitStatusEntries(gitFiles), [gitFiles]);
    const dirtyFilePaths = useMemo(
      () => new Set(workingTreeGitStatus.map((entry) => entry.path)),
      [workingTreeGitStatus],
    );
    // The index delivers fully git-ignored folders as childless collapsed rows;
    // their children stream in here as the user expands them.
    const {
      children: collapsedChildren,
      invalidate: invalidateCollapsedChildren,
      truncatedCount,
    } = useCollapsedDirectoryChildren({
      deviceId,
      entries,
      expandedIds,
      projectRoot,
    });
    // The sandbox index arrives whole, so matching it here costs one pass and
    // needs no third search transport. Matching on the path, not the name,
    // keeps `reports/q3` finding the file inside `reports`.
    const sandboxMatches = useMemo(() => {
      if (!isSandbox || !normalizedDebouncedQuery) return undefined;
      const needle = normalizedDebouncedQuery.toLowerCase();

      return entries
        .filter((entry) => !entry.isDirectory && entry.relativePath.toLowerCase().includes(needle))
        .slice(0, PROJECT_FILE_TREE_SEARCH_LIMIT);
    }, [entries, isSandbox, normalizedDebouncedQuery]);

    // Everything else searches over the wire. Through SWR rather than an
    // effect, so the query is deduped and cached — and, more to the point, so
    // it stops re-firing every time the file index refreshes, which an effect
    // reading `entries` did on each poll.
    const { data: remoteMatches, isLoading: isSearchingRemote } = useClientDataSWR(
      isSandbox || !normalizedDebouncedQuery
        ? null
        : [
            'project-file-search',
            deviceId,
            workingDirectory,
            normalizedDebouncedQuery,
            changedOnly,
            hideIgnored,
          ],
      () =>
        projectFileService
          .searchProjectFiles({
            changedOnly,
            deviceId,
            excludeIgnored: hideIgnored,
            limit: PROJECT_FILE_TREE_SEARCH_LIMIT,
            query: normalizedDebouncedQuery,
            scope: workingDirectory,
          })
          .then((result) => result?.entries ?? [])
          .catch((error) => {
            console.error('[Files] Failed to search project files:', error);
            return [] as ProjectFileIndexEntry[];
          }),
    );

    const searchEntries = isSandbox ? sandboxMatches : remoteMatches;
    const isSearching = !isSandbox && !!normalizedDebouncedQuery && isSearchingRemote;

    const baseEntries = useMemo(() => {
      const indexedEntries = isFiltering
        ? (searchEntries ?? [])
        : [...entries, ...collapsedChildren];
      const entriesWithDeleted = mergeMissingDeletedEntries(
        indexedEntries,
        isFiltering ? [] : (gitFiles?.deleted ?? []),
        projectRoot,
      );

      return entriesWithDeleted.filter((entry) => !isExcludedProjectFileEntry(entry));
    }, [collapsedChildren, entries, gitFiles?.deleted, isFiltering, projectRoot, searchEntries]);
    // The two views keep separate entries and nodes, so the project tree
    // survives a visit to Changes: switching back hands the tree the very same
    // nodes array, which it recognises instead of normalising every path again.
    const projectEntries = useMemo(
      () =>
        filterProjectFileEntries(baseEntries, NO_DIRTY_FILE_PATHS, {
          changedOnly: false,
          hideIgnored,
        }),
      [baseEntries, hideIgnored],
    );
    const changesEntries = useMemo(
      () =>
        changedOnly
          ? filterProjectFileEntries(baseEntries, dirtyFilePaths, {
              changedOnly: true,
              hideIgnored,
            })
          : undefined,
      [baseEntries, changedOnly, dirtyFilePaths, hideIgnored],
    );
    const displayEntries = changesEntries ?? projectEntries;
    const projectNodes = useMemo(
      () => buildTreeNodes(projectEntries, projectRootName),
      [projectEntries, projectRootName],
    );
    const changesNodes = useMemo(
      () => (changesEntries ? buildTreeNodes(changesEntries, projectRootName) : undefined),
      [changesEntries, projectRootName],
    );
    const nodes = changesNodes ?? projectNodes;
    const gitStatus = useMemo(
      () =>
        prefixGitStatusPaths(
          [...buildIgnoredGitStatusEntries(displayEntries), ...workingTreeGitStatus],
          projectRootName,
        ),
      [displayEntries, projectRootName, workingTreeGitStatus],
    );
    // Pre-expand top-level directories so the user sees something useful on first
    // paint without having to click through every folder.
    const defaultExpandedIds = useMemo(
      () =>
        nodes
          .filter(
            (node) =>
              node.id === PROJECT_ROOT_NODE_ID || (node.isFolder && (isFiltering || changedOnly)),
          )
          .map((node) => node.id),
      [changedOnly, isFiltering, nodes],
    );
    const treeStyleVars = useMemo(
      () =>
        getExplorerTreeStyleVars({
          reserveChevronSlot: nodes.some((node) => node.isFolder),
          rowGap: density.gap,
        }),
      [density.gap, nodes],
    );

    useEffect(() => {
      setViewMode('project');
    }, [deviceId, workingDirectory]);

    useEffect(() => {
      if (projectSource && projectSource !== 'git') setViewMode('project');
    }, [projectSource]);

    // Skip resyncs when defaultExpandedIds is structurally unchanged so the user's expansions survive re-renders.
    const prevDefaultRef = useRef<string[]>([]);
    useEffect(() => {
      const next = defaultExpandedIds.join('\0');
      const prev = prevDefaultRef.current.join('\0');
      if (next === prev) return;
      prevDefaultRef.current = defaultExpandedIds;
      setExpandedIds(defaultExpandedIds);
    }, [defaultExpandedIds]);

    const treeRef = useRef<ExplorerTreeHandle>(null);

    const handleCollapseAll = useCallback(() => {
      treeRef.current?.setExpanded([]);
      setExpandedIds([]);
    }, []);

    useEffect(() => {
      if (!isFiltering) return;
      treeRef.current?.setExpanded(defaultExpandedIds);
    }, [defaultExpandedIds, isFiltering]);

    const revealRequest = useGlobalStore((s) => s.status.workingSidebarRevealRequest);

    useEffect(() => {
      if (!revealRequest) return;
      const { path, nonce: _nonce } = revealRequest;

      const nodeIds = new Set(nodes.map((n) => n.id));
      if (!nodeIds.has(path)) return;

      const ancestors = [PROJECT_ROOT_NODE_ID, ...getAncestorIds(path)];
      const nextExpanded = Array.from(new Set([...expandedIds, ...ancestors]));
      treeRef.current?.setExpanded(nextExpanded);
      treeRef.current?.select(path);
      treeRef.current?.focus(path);
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [revealRequest?.nonce, nodes]);

    const clearDisplayFilter = useCallback(() => {
      setSearchExpanded(false);
      setDebouncedQuery('');
      setViewMode('project');
      setHideIgnored(false);
    }, []);
    const knownEntries = useMemo(
      () => [...entries, ...collapsedChildren],
      [collapsedChildren, entries],
    );
    const deletedPaths = useMemo(() => new Set(gitFiles?.deleted ?? []), [gitFiles?.deleted]);
    const actions = useFileTreeActions({
      deletedPaths,
      deviceId,
      dirtyFilePaths,
      expandedIds,
      hasDisplayFilter,
      invalidateCollapsedChildren,
      knownEntries,
      nodes,
      onClearDisplayFilter: clearDisplayFilter,
      onCollapseAll: handleCollapseAll,
      projectRoot,
      sandboxEphemeral,
      sandboxInstanceId,
      sandboxTopicId,
      treeRef,
      workingDirectory,
    });

    // Tree-level actions live behind "…" so the header keeps room: creating at
    // the project root, refresh, then the ignored-files filter.
    const moreItems = useMemo(
      () => [
        // Absent for a read-only tree (a persistent sandbox instance), whose
        // files the mutation helpers cannot reach.
        ...(actions.startCreateFromHeader
          ? [
              {
                icon: <FilePlusIcon size={14} />,
                key: 'new-file',
                label: t('workingPanel.files.actions.newFile'),
                onClick: () => actions.startCreateFromHeader?.('file'),
              },
              {
                icon: <FolderPlusIcon size={14} />,
                key: 'new-folder',
                label: t('workingPanel.files.actions.newFolder'),
                onClick: () => actions.startCreateFromHeader?.('folder'),
              },
              { key: 'divider-refresh', type: 'divider' as const },
            ]
          : []),
        {
          disabled: actions.refreshing || wake.status === 'waking',
          icon: <RotateCwIcon size={14} />,
          key: 'refresh',
          label: t('workingPanel.files.actions.refresh'),
          onClick: () => {
            if (wake.sleeping || wake.status === 'failed' || wake.status === 'starting') {
              wake.retry();
              return;
            }
            void actions.refresh();
          },
        },
        { key: 'divider-filters', type: 'divider' as const },
        {
          checked: hideIgnored,
          key: 'hide-ignored',
          label: t('workingPanel.files.filters.hideIgnored'),
          onCheckedChange: setHideIgnored,
          type: 'checkbox' as const,
        },
      ],
      [actions, hideIgnored, t, wake],
    );

    const isEmpty = displayEntries.length === 0;
    // A large project's saved tree keeps only its shallowest entries. Its own
    // refresh replaces it within moments; only when that refresh is not running
    // (it failed, or has not been retried) is the partial tree worth flagging.
    const showsPartialIndex = isPersistedPartialIndex(data) && !isValidating;
    // A restored tree / overlay is painted before the host answers again. When
    // that refresh fails (or `getProjectFileIndex` returns null while offline)
    // the saved view stays on screen, so it must say that it could not be
    // revalidated instead of reading as the current directory.
    const showsRefreshFailure =
      !!data &&
      Boolean(
        error ||
        gitError ||
        (deviceId && !isSandbox && deviceConfirmed && device && !device.online),
      );
    const emptyStateKind = resolveFilesEmptyState({
      device,
      deviceConfirmed,
      deviceId: isSandbox ? undefined : deviceId,
      hasDisplayFilter,
      hasError: Boolean(error),
      wake,
    });
    const footerNoticeKind = resolveFilesFooterNotice({
      dataTruncated: Boolean(data?.truncated),
      device,
      deviceConfirmed,
      deviceId: isSandbox ? undefined : deviceId,
      folderTruncatedCount: truncatedCount,
      showsPartialIndex,
      showsRefreshFailure,
      wake,
    });

    if (!data && isLoading) {
      return <SkeletonList compact className={stylex.props(styles.skeleton).className} rows={8} />;
    }

    // A temporary sandbox with no tree says why rather than showing an empty
    // one: an empty tree after a recycle reads as "the agent wrote nothing".
    if (data?.sandboxState) {
      const expired = data.sandboxState === 'expired';
      return (
        <Center flex={1} height={'100%'} paddingBlock={24} paddingInline={16}>
          <Empty
            action={expired && inRouter ? <SandboxExpiredCloudAction /> : undefined}
            icon={expired ? TimerOffIcon : BoxIcon}
            description={t(
              expired
                ? 'workingPanel.files.sandbox.expiredDesc'
                : 'workingPanel.files.sandbox.notStartedDesc',
            )}
            title={t(
              expired
                ? 'workingPanel.files.sandbox.expired'
                : 'workingPanel.files.sandbox.notStarted',
            )}
          />
        </Center>
      );
    }

    return (
      <Flexbox
        height={'100%'}
        style={{ overflow: 'hidden' }}
        width={'100%'}
        onKeyDownCapture={reportActivity}
        onPointerDownCapture={reportActivity}
      >
        <div {...stylex.props(styles.subheader)}>
          {searchExpanded ? (
            <div {...stylex.props(styles.search)}>
              <FilesSearchBar
                onClose={() => setSearchExpanded(false)}
                onDebouncedChange={setDebouncedQuery}
              />
            </div>
          ) : (
            <>
              <ActionIcon
                active={viewMode === 'project'}
                aria-pressed={viewMode === 'project'}
                icon={FolderTreeIcon}
                size={'small'}
                title={t('workingPanel.files.views.project')}
                onClick={() => setViewMode('project')}
              />
              <ActionIcon
                active={viewMode === 'changes'}
                aria-pressed={viewMode === 'changes'}
                disabled={data?.source !== 'git'}
                icon={GitCompareArrowsIcon}
                size={'small'}
                title={t('workingPanel.files.views.changes')}
                onClick={() => setViewMode('changes')}
              />
              <div style={{ flex: 1 }} />
            </>
          )}
          {!searchExpanded && (
            <ActionIcon
              icon={SearchIcon}
              size={'small'}
              title={t('workingPanel.files.search')}
              onClick={() => setSearchExpanded(true)}
            />
          )}
          <ActionIcon
            disabled={nodes.length === 0}
            icon={FoldVerticalIcon}
            size={'small'}
            title={t('workingPanel.files.collapseAll')}
            onClick={handleCollapseAll}
          />
          <DropdownMenu items={moreItems} placement={'bottomRight'}>
            <ActionIcon
              active={hideIgnored}
              icon={EllipsisIcon}
              loading={actions.refreshing}
              size={'small'}
              title={t('workingPanel.files.actions.more')}
            />
          </DropdownMenu>
        </div>
        {isEmpty && isFiltering && isSearching ? (
          <SkeletonList compact className={stylex.props(styles.skeleton).className} rows={4} />
        ) : isEmpty && !actions.pendingCreate ? (
          <Center flex={1} paddingBlock={24} paddingInline={16}>
            {emptyStateKind === 'cloud-waking' ? (
              <Empty
                description={t('workingPanel.files.cloudSleeping.wakingDesc')}
                image={<Icon spin icon={LoaderCircleIcon} size={28} />}
                title={
                  wake.deviceName
                    ? t('workingPanel.localFile.cloudWaking.titleNamed', { name: wake.deviceName })
                    : t('workingPanel.localFile.cloudWaking.title')
                }
              />
            ) : emptyStateKind === 'cloud-sleeping' ? (
              <Empty
                description={t('workingPanel.files.cloudSleeping.emptyDesc')}
                icon={CloudIcon}
                action={
                  <Button
                    icon={<Icon icon={CloudIcon} size={14} />}
                    size={'small'}
                    variant={'primary'}
                    onClick={wake.retry}
                  >
                    {t('workingPanel.files.cloudSleeping.wakeAction')}
                  </Button>
                }
                title={
                  wake.deviceName
                    ? t('workingPanel.files.cloudSleeping.emptyTitleNamed', {
                        name: wake.deviceName,
                      })
                    : t('workingPanel.files.cloudSleeping.emptyTitle')
                }
              />
            ) : emptyStateKind === 'cloud-wake-refused-funds' ||
              emptyStateKind === 'cloud-wake-refused-quota' ? (
              <Empty
                action={inRouter ? <CloudWakeUpgradeAction /> : undefined}
                icon={CloudOffIcon}
                title={t(
                  emptyStateKind === 'cloud-wake-refused-funds'
                    ? 'heteroAgent.executionTarget.wakeNoDeviceTime'
                    : 'heteroAgent.executionTarget.wakeRunningLimit',
                )}
              />
            ) : emptyStateKind === 'cloud-wake-slow' || emptyStateKind === 'cloud-wake-failed' ? (
              <Empty
                icon={CloudOffIcon}
                action={
                  <Button
                    icon={<Icon icon={RotateCwIcon} size={14} />}
                    size={'small'}
                    onClick={wake.retry}
                  >
                    {t('workingPanel.localFile.cloudWakeRetry')}
                  </Button>
                }
                title={t(
                  emptyStateKind === 'cloud-wake-slow'
                    ? 'workingPanel.localFile.cloudWakeSlow.title'
                    : 'workingPanel.localFile.cloudWakeFailed.title',
                )}
              />
            ) : emptyStateKind === 'device-offline' ? (
              <Empty
                description={t('workingPanel.localFile.deviceOffline.desc')}
                icon={MonitorOffIcon}
                title={t('workingPanel.localFile.deviceOffline.title')}
              />
            ) : (
              /* A failed read and an empty directory look identical once the tree
                is empty, and they are not the same thing to act on: one is
                "nothing here yet", the other is "we could not find out". Saying
                the workspace is empty when the listing failed is the worse of the
                two lies — it invites the user to conclude their files are gone. */
              <Empty
                icon={emptyStateKind === 'unreadable' ? FileWarningIcon : FileIcon}
                description={t(
                  emptyStateKind === 'unreadable'
                    ? 'workingPanel.files.unreadable'
                    : emptyStateKind === 'no-search-results'
                      ? 'workingPanel.files.noSearchResults'
                      : 'workingPanel.files.empty',
                )}
              />
            )}
          </Center>
        ) : (
          <div className={stylex.props(styles.tree).className} style={treeStyleVars}>
            <ExplorerTree<ProjectFileIndexEntry>
              iconsColored
              canDrag={actions.canDrag}
              canDrop={actions.canDrop}
              canRename={actions.canRename}
              defaultExpandedIds={defaultExpandedIds}
              getBlankContextMenuItems={actions.getBlankContextMenuItems}
              getContextMenuItems={actions.getContextMenuItems}
              gitStatus={gitStatus}
              iconSet="complete"
              itemHeight={density.treeItemHeight}
              nodes={nodes}
              ref={treeRef}
              style={{ height: '100%' }}
              unsafeCSS={FILE_TREE_UNSAFE_CSS}
              validateName={actions.validateName}
              onCommitCreate={actions.onCommitCreate}
              onCommitRename={actions.onCommitRename}
              onExpandedChange={setExpandedIds}
              onMove={actions.onMove}
              onNodeClick={actions.handleNodeClick}
              onNodeDragStart={actions.handleNodeDragStart}
              onTreeKeyDown={actions.handleTreeKeyDown}
            />
          </div>
        )}
        {footerNoticeKind === 'cloud-waking' ? (
          <div {...stylex.props(styles.statusBar)}>
            <div {...stylex.props(styles.statusLabel)}>
              <Icon spin icon={LoaderCircleIcon} size={13} />
              <span {...stylex.props(styles.statusLabelText)}>
                {t('workingPanel.files.cloudSleeping.wakingNotice')}
              </span>
            </div>
          </div>
        ) : footerNoticeKind === 'cloud-wake-refused-funds' ||
          footerNoticeKind === 'cloud-wake-refused-quota' ? (
          <div {...stylex.props(styles.statusBar)}>
            <div {...stylex.props(styles.statusLabel)}>
              <Icon icon={CloudOffIcon} size={13} />
              <span {...stylex.props(styles.statusLabelText)}>
                {t(
                  footerNoticeKind === 'cloud-wake-refused-funds'
                    ? 'heteroAgent.executionTarget.wakeNoDeviceTime'
                    : 'heteroAgent.executionTarget.wakeRunningLimit',
                )}
              </span>
            </div>
            {inRouter && <CloudWakeUpgradeAction variant={'outline'} />}
          </div>
        ) : footerNoticeKind === 'cloud-sleeping' ||
          footerNoticeKind === 'cloud-wake-slow' ||
          footerNoticeKind === 'cloud-wake-failed' ? (
          <div {...stylex.props(styles.statusBar)}>
            <div {...stylex.props(styles.statusLabel)}>
              <Icon
                icon={footerNoticeKind === 'cloud-sleeping' ? CloudIcon : CloudOffIcon}
                size={13}
              />
              <span {...stylex.props(styles.statusLabelText)}>
                {t(
                  footerNoticeKind === 'cloud-sleeping'
                    ? 'workingPanel.files.cloudSleeping.cachedNotice'
                    : footerNoticeKind === 'cloud-wake-slow'
                      ? 'workingPanel.localFile.cloudWakeSlow.title'
                      : 'workingPanel.localFile.cloudWakeFailed.title',
                )}
              </span>
            </div>
            <Button size={'small'} variant={'outline'} onClick={wake.retry}>
              {t('workingPanel.files.cloudSleeping.wakeAction')}
            </Button>
          </div>
        ) : footerNoticeKind === 'device-offline' ? (
          <div {...stylex.props(styles.statusBar)}>
            <div {...stylex.props(styles.statusLabel)}>
              <Icon icon={MonitorOffIcon} size={13} />
              <span {...stylex.props(styles.statusLabelText)}>
                {t('workingPanel.files.deviceOfflineNotice')}
              </span>
            </div>
          </div>
        ) : footerNoticeKind === 'refresh-failed' ? (
          <div {...stylex.props(styles.statusBar)}>
            <div {...stylex.props(styles.statusLabel)}>
              <span {...stylex.props(styles.statusLabelText)}>
                {t('workingPanel.files.listRefreshFailed')}
              </span>
            </div>
            <ActionIcon
              icon={RotateCwIcon}
              loading={actions.refreshing}
              size={12}
              title={t('workingPanel.files.actions.refresh')}
              onClick={() => void actions.refresh()}
            />
          </div>
        ) : footerNoticeKind === 'partial-index' ? (
          <div {...stylex.props(styles.truncated)}>
            {t('workingPanel.files.partialIndexNotice')}
          </div>
        ) : footerNoticeKind === 'index-truncated' ? (
          <div {...stylex.props(styles.truncated)}>
            {t('workingPanel.files.indexTruncatedNotice')}
          </div>
        ) : (
          footerNoticeKind === 'folder-truncated' && (
            <div {...stylex.props(styles.truncated)}>{t('workingPanel.files.truncatedNotice')}</div>
          )
        )}
      </Flexbox>
    );
  },
);

Files.displayName = 'AgentWorkingSidebarFiles';

export default Files;
