import type {
  ChatTopic,
  ChatTopicMetadata,
  ChatTopicStatus,
  GroupedTopic,
  TimeGroupId,
} from '@lobechat/types';
import {
  agentDisplayName,
  getWorkingDirEffectivePath,
  getWorkingDirSourcePath,
} from '@lobechat/types';
import dayjs from 'dayjs';
import isToday from 'dayjs/plugin/isToday';
import isYesterday from 'dayjs/plugin/isYesterday';

// Initialize dayjs plugins
dayjs.extend(isToday);
dayjs.extend(isYesterday);

/** Time bucket of a timestamp: today, yesterday, this week, this month, a month or a year. */
export const getTimeGroupId = (timestamp: number): TimeGroupId => {
  const date = dayjs(timestamp);
  const now = dayjs();

  if (date.isToday()) {
    return 'today';
  }

  if (date.isYesterday()) {
    return 'yesterday';
  }

  // Within 7 days (excluding today and yesterday)
  const weekAgo = now.subtract(7, 'day');
  if (date.isAfter(weekAgo) && !date.isToday() && !date.isYesterday()) {
    return 'week';
  }

  // Current month (excluding dates already grouped above)
  // Use native month and year comparison
  if (date.month() === now.month() && date.year() === now.year()) {
    return 'month';
  }

  // Other months of the current year
  if (date.year() === now.year()) {
    return `${date.year()}-${(date.month() + 1).toString().padStart(2, '0')}`;
  }

  // Earlier years
  return `${date.year()}`;
};

/** Orders time buckets newest first: the fixed buckets, then months and years. */
export const sortTimeGroups = <T extends { id: string }>(groups: T[]): T[] => {
  const orderMap = new Map<string, number>([
    ['today', 0],
    ['yesterday', 1],
    ['week', 2],
    ['month', 3],
  ]);

  // Set the order of fixed groups

  return groups.sort((a, b) => {
    const orderA = orderMap.get(a.id) ?? Number.MAX_SAFE_INTEGER;
    const orderB = orderMap.get(b.id) ?? Number.MAX_SAFE_INTEGER;

    if (orderA !== Number.MAX_SAFE_INTEGER || orderB !== Number.MAX_SAFE_INTEGER) {
      return orderA - orderB;
    }

    // For year-month and year format groups, sort in descending chronological order
    return b.id.localeCompare(a.id);
  });
};

/**
 * Resolve the timestamp a topic sorts/groups by for the given field. For
 * `updatedAt` this is the server-provided `sortUpdatedAt` (latest message
 * activity), falling back to the raw `updatedAt` when absent — so the sidebar
 * order matches the server ORDER BY and doesn't jump.
 */
export const getTopicSortTime = (topic: ChatTopic, field: 'createdAt' | 'updatedAt'): number =>
  field === 'updatedAt' ? (topic.sortUpdatedAt ?? topic.updatedAt) : topic.createdAt;

// Generic time-based grouping parameterized by field
const groupTopicsByField = (
  topics: ChatTopic[],
  field: 'createdAt' | 'updatedAt',
): GroupedTopic[] => {
  if (!topics.length) return [];

  const sortedTopics = [...topics].sort(
    (a, b) => getTopicSortTime(b, field) - getTopicSortTime(a, field),
  );
  const groupsMap = new Map<TimeGroupId, ChatTopic[]>();

  for (const topic of sortedTopics) {
    const groupId = getTimeGroupId(getTopicSortTime(topic, field));
    const existing = groupsMap.get(groupId);
    if (existing) {
      existing.push(topic);
    } else {
      groupsMap.set(groupId, [topic]);
    }
  }

  const result = Array.from(groupsMap.entries()).map(([id, children]) => ({
    children,
    id,
  }));

  return sortTimeGroups(result);
};

export const groupTopicsByTime = (topics: ChatTopic[]) => groupTopicsByField(topics, 'createdAt');
export const groupTopicsByUpdatedTime = (topics: ChatTopic[]) =>
  groupTopicsByField(topics, 'updatedAt');

// Project-based grouping
const NO_PROJECT_GROUP_ID = 'no-project';
const PROJECT_GROUP_PREFIX = 'project:';
const PROJECT_ID_GROUP_PREFIX = 'project-id:';

/**
 * Normalizes project display names to their shortest distinguishing path suffix.
 *
 * Before:
 * - "/Users/me/Git/lobehub/lobehub", "/Users/me/work/lobehub/lobehub"
 *
 * After:
 * - "Git/lobehub/lobehub", "work/lobehub/lobehub"
 */
// Extract the final path segment as display name; supports POSIX and Windows separators.
// Expand only colliding names so unrelated private ancestors stay out of the sidebar.
const getProjectName = (
  dir: string,
  segments: string[],
  suffixCounts: Map<string, number>,
): string => {
  // The first unique suffix reveals only as much of the path as needed.
  for (let depth = 1; depth <= segments.length; depth++) {
    const name = segments.slice(-depth).join('/');
    if (suffixCounts.get(name) === 1) return name;
  }

  // Preserve absolute/relative and separator distinctions when all segments match.
  return dir;
};

const normalizeWorkingDirectory = (dir: string): string => dir.trim().replace(/[/\\]+$/, '');

const normalizeOptionalWorkingDirectory = (dir: string | undefined): string | undefined => {
  if (!dir) return undefined;
  const normalized = normalizeWorkingDirectory(dir);
  return normalized || undefined;
};

// Prefer the structured `workingDirectoryConfig`; fall back to the raw
// `workingDirectory`. `workingDirectory` is typed as a string, but a malformed
// topic may have persisted a `WorkingDirConfig` object into it (see #17050).
// Routing the whole thing through the extractor (which accepts `string |
// WorkingDirConfig`) yields the path for either shape instead of crashing
// `normalizeWorkingDirectory` with `dir.trim is not a function`.
export const getTopicMetadataWorkingDirectorySourcePath = (
  metadata?: ChatTopicMetadata,
): string | undefined =>
  normalizeOptionalWorkingDirectory(
    getWorkingDirSourcePath(metadata?.workingDirectoryConfig ?? metadata?.workingDirectory),
  );

export const getTopicMetadataWorkingDirectoryEffectivePath = (
  metadata?: ChatTopicMetadata,
): string | undefined =>
  normalizeOptionalWorkingDirectory(
    getWorkingDirEffectivePath(metadata?.workingDirectoryConfig ?? metadata?.workingDirectory),
  );

export const getTopicWorkingDirectorySourcePath = (topic: ChatTopic): string | undefined =>
  getTopicMetadataWorkingDirectorySourcePath(topic.metadata);

export const getTopicWorkingDirectoryEffectivePath = (topic: ChatTopic): string | undefined =>
  getTopicMetadataWorkingDirectoryEffectivePath(topic.metadata);

/**
 * Groups topics by their owning project, falling back to source directory and
 * raw path identities for topics that carry no project binding.
 *
 * Use when:
 * - Rendering project groups in a topic sidebar or management view.
 *
 * Expects:
 * - Topics with optional `projectId` / `projectWorkingDirectoryId` bindings
 *   and optional source or worktree directory metadata.
 * - A timestamp field for descending activity order.
 *
 * Returns:
 * - `project-id:{projectId}` groups that merge every directory of one project
 *   into a single group, `project-directory:{id}` / path-based IDs for topics
 *   without a project, and `no-project` last.
 * - Groups ordered with explicit-project groups first (the binding is
 *   deliberate, not inferred from a directory), then directory-derived groups,
 *   then `no-project`; each tier keeps most-recent-activity order.
 * - Basenames for unique projects and distinguishing path suffixes for collisions.
 *   The same folder on several machines is one name; each of those groups
 *   carries its `deviceId` so the renderer can tell them apart.
 *
 * `localDeviceIds` are the device identities this machine is registered
 * under (its personal device first, then its workspace device): a folder used
 * through any of them is the same folder on disk, so it forms one group keyed
 * by the first id.
 */
export const groupTopicsByProject = (
  topics: ChatTopic[],
  field: 'createdAt' | 'updatedAt',
  { localDeviceIds }: { localDeviceIds?: readonly string[] } = {},
): GroupedTopic[] => {
  if (!topics.length) return [];

  const groupsMap = new Map<
    string,
    { children: ChatTopic[]; deviceId?: string; paths: Set<string> }
  >();
  const canonicalDeviceId = (deviceId: string | undefined) =>
    deviceId && localDeviceIds?.includes(deviceId) ? localDeviceIds[0] : deviceId;

  for (const topic of topics) {
    const normalized = getTopicWorkingDirectorySourcePath(topic) ?? '';
    const deviceId = canonicalDeviceId(topic.metadata?.boundDeviceId);
    const id = topic.projectId
      ? `${PROJECT_ID_GROUP_PREFIX}${topic.projectId}`
      : topic.projectWorkingDirectoryId
        ? `project-directory:${topic.projectWorkingDirectoryId}`
        : normalized
          ? `${PROJECT_GROUP_PREFIX}${deviceId ? `${deviceId}:` : ''}${normalized}`
          : NO_PROJECT_GROUP_ID;
    const existing = groupsMap.get(id);
    if (existing) {
      existing.children.push(topic);
      if (normalized) existing.paths.add(normalized);
    } else {
      groupsMap.set(id, {
        children: [topic],
        // Only a folder group is tied to one machine by its id.
        deviceId: id.startsWith(PROJECT_GROUP_PREFIX) ? deviceId : undefined,
        paths: normalized ? new Set([normalized]) : new Set(),
      });
    }
  }

  // Sort topics inside each group by chosen field desc
  for (const group of groupsMap.values()) {
    group.children.sort((a, b) => getTopicSortTime(b, field) - getTopicSortTime(a, field));
  }

  // Count suffixes once so an expanding project list does not compare every pair
  // of paths. Each distinct path counts once, however many groups show it: a
  // folder seen on several machines is told apart by its device, and a project
  // registering the same folder by its project name — not by a longer path.
  const suffixCounts = new Map<string, number>();
  const folderGroupsByPath = new Map<string, number>();
  for (const [id, { paths }] of groupsMap) {
    if (!id.startsWith(PROJECT_GROUP_PREFIX)) continue;
    for (const path of paths) folderGroupsByPath.set(path, (folderGroupsByPath.get(path) ?? 0) + 1);
  }
  const countedPaths = new Set<string>();
  for (const { paths } of groupsMap.values()) {
    for (const path of paths) {
      if (countedPaths.has(path)) continue;
      countedPaths.add(path);
      const segments = path.split(/[/\\]+/).filter(Boolean);
      for (let depth = 1; depth <= segments.length; depth++) {
        const suffix = segments.slice(-depth).join('/');
        suffixCounts.set(suffix, (suffixCounts.get(suffix) ?? 0) + 1);
      }
    }
  }
  const groups: GroupedTopic[] = Array.from(groupsMap.entries()).map(
    ([id, { children, deviceId, paths }]) => {
      // A merged project group spans directories; its most recently active
      // directory names the group. Groups without any path stay title-less and
      // let the renderer resolve the project name from its directory registry.
      const primaryPath =
        id === NO_PROJECT_GROUP_ID
          ? undefined
          : (children
              .map((topic) => getTopicWorkingDirectorySourcePath(topic))
              .find((path): path is string => !!path) ?? [...paths][0]);
      const sharesPathWithAnotherMachine =
        !!deviceId && !!primaryPath && (folderGroupsByPath.get(primaryPath) ?? 0) > 1;
      return {
        children,
        ...(sharesPathWithAnotherMachine && { deviceId }),
        id,
        title:
          id === NO_PROJECT_GROUP_ID || !primaryPath
            ? undefined
            : getProjectName(
                primaryPath,
                primaryPath.split(/[/\\]+/).filter(Boolean),
                suffixCounts,
              ),
      };
    },
  );

  // Explicit-project groups first (the `projectId` binding is deliberate, not
  // inferred), then directory-derived groups, then "no project" last. Within a
  // tier the most recently active group leads.
  const groupRank = (id: string): number => {
    if (id === NO_PROJECT_GROUP_ID) return 2;
    return id.startsWith(PROJECT_ID_GROUP_PREFIX) ? 0 : 1;
  };

  return groups.sort((a, b) => {
    const rankDiff = groupRank(a.id) - groupRank(b.id);
    if (rankDiff !== 0) return rankDiff;
    const aTime = a.children[0] ? getTopicSortTime(a.children[0], field) : 0;
    const bTime = b.children[0] ? getTopicSortTime(b.children[0], field) : 0;
    return bTime - aTime;
  });
};

// Agent-based grouping
const NO_AGENT_GROUP_ID = 'no-agent';
const AGENT_GROUP_PREFIX = 'agent:';

/**
 * Topics only carry agent attribution on feeds that join it in (the project
 * topic list selects `agentId` / `agentTitle` / `agentName` / `agentAvatar`
 * per row); per-agent sidebar buckets omit it and every row resolves to the
 * single `no-agent` bucket, where the renderer shows the active agent.
 */
interface AgentAttributedTopic extends ChatTopic {
  agentId?: string | null;
  agentName?: string | null;
  agentTitle?: string | null;
}

/**
 * Groups topics by their creating agent with agent-attributed titles.
 *
 * Use when:
 * - Rendering the "group by agent" mode in a topic sidebar whose topics span
 *   multiple agents (e.g. the project topic list).
 *
 * Returns:
 * - `agent:{agentId}` groups sorted by most recent activity, titled with the
 *   first row's agent display name (name, else title), and a title-less
 *   `no-agent` bucket for rows without attribution (the renderer names those
 *   from its agent context).
 */
export const groupTopicsByAgent = (
  topics: AgentAttributedTopic[],
  field: 'createdAt' | 'updatedAt',
): GroupedTopic[] => {
  if (!topics.length) return [];

  const groupsMap = new Map<string, AgentAttributedTopic[]>();
  for (const topic of topics) {
    const id = topic.agentId ? `${AGENT_GROUP_PREFIX}${topic.agentId}` : NO_AGENT_GROUP_ID;
    const existing = groupsMap.get(id);
    if (existing) {
      existing.push(topic);
    } else {
      groupsMap.set(id, [topic]);
    }
  }

  for (const children of groupsMap.values()) {
    children.sort((a, b) => getTopicSortTime(b, field) - getTopicSortTime(a, field));
  }

  return Array.from(groupsMap.entries())
    .map(([id, children]) => ({
      children,
      id,
      title: agentDisplayName({
        name: children[0]?.agentName,
        title: children[0]?.agentTitle,
      }),
    }))
    .sort((a, b) => {
      const aTime = a.children[0] ? getTopicSortTime(a.children[0], field) : 0;
      const bTime = b.children[0] ? getTopicSortTime(b.children[0], field) : 0;
      return bTime - aTime;
    });
};

// Device-based grouping
const NO_DEVICE_GROUP_ID = 'no-device';
const DEVICE_GROUP_PREFIX = 'device:';

/**
 * The directory shape `groupTopicsByDevice` needs to resolve a topic's device
 * from its `projectWorkingDirectoryId` — structurally satisfied by the
 * store's `ProjectDirectory`.
 */
export interface TopicDeviceDirectory {
  deviceId?: string | null;
  id: string;
}

/**
 * Groups topics by the device they run on.
 *
 * Use when:
 * - Rendering the "group by device" mode in a project-scoped topic sidebar
 *   whose topics span multiple machines.
 *
 * Expects:
 * - Topics with optional `metadata.boundDeviceId` (an explicit device binding
 *   wins) and optional `projectWorkingDirectoryId`, resolved to a device via
 *   `directories`.
 *
 * Returns:
 * - `device:{deviceId}` groups sorted by most recent activity (this machine's
 *   identities share the `device:` group of its first `localDeviceIds` entry), and a
 *   title-less `no-device` bucket for rows without any device attribution.
 *   Groups carry no title — the renderer names them from its directory and
 *   device registries.
 */
/**
 * The device a topic runs on: an explicit `metadata.boundDeviceId` wins, then
 * the device of its project working directory. Shared by device grouping and
 * the project sidebar's device filter so both attribute topics the same way.
 */
export const createTopicDeviceResolver = (directories?: ReadonlyArray<TopicDeviceDirectory>) => {
  const deviceIdByDirectoryId = new Map(
    (directories ?? []).map((directory) => [directory.id, directory.deviceId]),
  );
  return (topic: ChatTopic): string | undefined =>
    topic.metadata?.boundDeviceId ??
    (topic.projectWorkingDirectoryId
      ? (deviceIdByDirectoryId.get(topic.projectWorkingDirectoryId) ?? undefined)
      : undefined);
};

export const groupTopicsByDevice = (
  topics: ChatTopic[],
  field: 'createdAt' | 'updatedAt',
  directories?: ReadonlyArray<TopicDeviceDirectory>,
  /** This machine's device identities (personal first): one machine, one group. */
  { localDeviceIds }: { localDeviceIds?: readonly string[] } = {},
): GroupedTopic[] => {
  if (!topics.length) return [];

  const resolveDeviceId = createTopicDeviceResolver(directories);
  const groupsMap = new Map<string, ChatTopic[]>();
  for (const topic of topics) {
    const resolved = resolveDeviceId(topic);
    const deviceId = resolved && localDeviceIds?.includes(resolved) ? localDeviceIds[0] : resolved;
    const id = deviceId ? `${DEVICE_GROUP_PREFIX}${deviceId}` : NO_DEVICE_GROUP_ID;
    const existing = groupsMap.get(id);
    if (existing) {
      existing.push(topic);
    } else {
      groupsMap.set(id, [topic]);
    }
  }

  for (const children of groupsMap.values()) {
    children.sort((a, b) => getTopicSortTime(b, field) - getTopicSortTime(a, field));
  }

  return Array.from(groupsMap.entries())
    .map(([id, children]) => ({ children, id }))
    .sort((a, b) => {
      const aTime = a.children[0] ? getTopicSortTime(a.children[0], field) : 0;
      const bTime = b.children[0] ? getTopicSortTime(b.children[0], field) : 0;
      return bTime - aTime;
    });
};

// The display buckets for status grouping. These are NOT raw `ChatTopicStatus`
// values: the three states that need the user's attention — awaiting a human,
// failed, and an unread completion — collapse into a single `pending` bucket so
// the sidebar surfaces "needs attention" in one place. The remaining buckets map
// 1:1 to a status. The group `id` resolves its title via `groupTitle.byStatus.<id>`.
export type TopicStatusBucket =
  'pending' | 'running' | 'scheduled' | 'active' | 'completed' | 'archived';

// Fixed priority order: `pending` (needs attention) comes first, then running,
// then active; the remaining states fall below. Topics without a status are
// treated as `active`.
//
// The server orders the query by the underlying status priority (see
// `STATUS_SORT_RANK` in `@lobechat/database` topic model) so the right page is
// fetched; this only re-buckets that already-ordered page for display. The one
// client-only nuance is `loadingTopicIds` (a topic streaming right now), which
// the server can't know about — see `resolveStatusBucket`. The unread state is
// now a persisted `topics.status === 'unread'`, so it needs no client overlay.
export const STATUS_GROUP_ORDER: TopicStatusBucket[] = [
  'pending',
  'running',
  'scheduled',
  'active',
  'completed',
  'archived',
];

/**
 * Whether the server reports a run in progress on this topic, as far as a
 * topic list row can tell without a local operation.
 *
 * The persisted `running` status is written by the client that starts or
 * follows a run. A run the server starts on its own — `lh topic send`, an API
 * call, a wake-up — only sets `metadata.runningOperation`, so its topic stays
 * `active` until some client opens it. For those rows the list query returns
 * `runStartedAt` only while the operation the marker names is a live top-level
 * run (see `topicRunStartedAtColumn`); the marker check lets a client that
 * settled the run locally (which clears the marker) stop showing it before the
 * next fetch.
 */
export const isTopicRunningOnServer = (
  topic: Pick<ChatTopic, 'metadata' | 'runStartedAt' | 'status'>,
): boolean => {
  if (topic.status === 'running') return true;
  if (topic.status && topic.status !== 'active') return false;
  return topic.runStartedAt != null && !!topic.metadata?.runningOperation;
};

/**
 * Resolve the bucket a topic belongs to. Mirrors the icon precedence in the
 * sidebar `TopicItem`: anything needing attention (`waitingForHuman`, `failed`,
 * or an unread completion `unread`) lands in `pending`; then a topic actively
 * streaming on this client (`loadingTopicIds`, a transient client-only state the
 * server can't see) or persisted as `running` lands in `running`; then the
 * persisted status, defaulting to `active`.
 */
export const resolveStatusBucket = (
  topic: ChatTopic,
  loadingTopicIds?: ReadonlySet<string>,
): TopicStatusBucket => {
  if (topic.status === 'waitingForHuman' || topic.status === 'failed' || topic.status === 'unread')
    return 'pending';
  if (loadingTopicIds?.has(topic.id) || isTopicRunningOnServer(topic)) return 'running';
  // `scheduled` (the backend will run this later — a user-deferred send, or an
  // auto-continue after a rate limit) is its own bucket: it must NOT collapse
  // into `pending`, so users don't read it as "needs manual action".
  if (topic.status === 'scheduled') return 'scheduled';
  const status: ChatTopicStatus = topic.status ?? 'active';
  if (status === 'completed' || status === 'archived') return status;
  return 'active';
};

export const groupTopicsByStatus = (
  topics: ChatTopic[],
  field: 'createdAt' | 'updatedAt',
  loadingTopicIds?: ReadonlySet<string>,
): GroupedTopic[] => {
  if (!topics.length) return [];

  const groupsMap = new Map<TopicStatusBucket, ChatTopic[]>();

  for (const topic of topics) {
    const id = resolveStatusBucket(topic, loadingTopicIds);
    const existing = groupsMap.get(id);
    if (existing) {
      existing.push(topic);
    } else {
      groupsMap.set(id, [topic]);
    }
  }

  // Sort topics inside each group by chosen field desc
  for (const children of groupsMap.values()) {
    children.sort((a, b) => getTopicSortTime(b, field) - getTopicSortTime(a, field));
  }

  // Emit only non-empty groups, in the fixed priority order
  return STATUS_GROUP_ORDER.filter((status) => groupsMap.has(status)).map((status) => ({
    children: groupsMap.get(status)!,
    id: status,
  }));
};

/** Status buckets a list can be narrowed to; archived work has its own toggle. */
export const TOPIC_STATUS_FILTERS = ['pending', 'running', 'scheduled', 'active'] as const;
export type TopicStatusFilter = (typeof TOPIC_STATUS_FILTERS)[number];

/** `none` keeps the topics no device is attributed to. */
export type TopicDeviceFilter = string | 'none';

export interface TopicListFilter {
  device?: TopicDeviceFilter;
  status?: TopicStatusFilter;
}

/**
 * Narrow a topic list by status bucket and device, using the same attribution
 * as status and device grouping. An empty filter returns the list unchanged.
 */
export const filterTopics = (
  topics: ChatTopic[],
  filter: TopicListFilter,
  {
    directories,
    loadingTopicIds,
  }: {
    directories?: ReadonlyArray<TopicDeviceDirectory>;
    loadingTopicIds?: ReadonlySet<string>;
  } = {},
): ChatTopic[] => {
  const { device, status } = filter;
  if (!device && !status) return topics;
  const resolveDeviceId = createTopicDeviceResolver(directories);
  return topics.filter((topic) => {
    if (status && resolveStatusBucket(topic, loadingTopicIds) !== status) return false;
    if (device) {
      const deviceId = resolveDeviceId(topic);
      if (device === 'none' ? !!deviceId : deviceId !== device) return false;
    }
    return true;
  });
};
