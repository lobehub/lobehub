import { AVAILABLE_AGENTS_LIMIT } from '@lobechat/mecha';
import { RequestTrigger } from '@lobechat/types';
import { and, desc, eq, inArray, ne } from 'drizzle-orm';
import pMap from 'p-map';

import { agents } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { buildWorkspaceWhere } from '@/database/utils/workspace';
import type { ToolDefinition } from '@/server/modules/AgentLoop/proto/plan_pb';
import { canPerformResourceAction } from '@/server/services/resourcePermission';
import { resolveWorkspaceGrantedPermissions } from '@/server/services/workspacePermission';

import type { InternalExecAgentParams } from '../aiAgent/types';
import { canonical, type HostSources } from './sources';
import { sha256 } from './state';
import { toolMaterial } from './toolInstructions';

type Selection = NonNullable<HostSources['delegation']>;
type DirectoryScope = { db: LobeChatDatabase; userId: string; workspaceId?: string | null };
type Authority = Pick<ToolDefinition, 'apiName' | 'executor' | 'namespace' | 'scopes'>;

/** Keep only the request's selectors. Display names always come from
 * currently authorized rows, never from a user-supplied mention payload. */
export function delegationSelection(params: InternalExecAgentParams) {
  if (
    params.shareGate ||
    params.appContext?.groupId ||
    params.appContext?.isSubAgent ||
    params.appContext?.isolationThread ||
    params.parentOperationId ||
    params.exclusivePluginIds ||
    params.disableTools ||
    params.botContext ||
    params.discordContext ||
    (params.trigger !== RequestTrigger.Chat && params.trigger !== RequestTrigger.Cli)
  )
    return;
  return { mentions: [...new Set(params.mentionedAgents?.map((m) => m.id) ?? [])] };
}

async function loadDirectory(
  scope: DirectoryScope,
  agentId: string,
  shared: boolean,
  ids?: string[],
) {
  if (ids && !ids.length) return [];
  const { db, userId } = scope;
  const workspaceId = scope.workspaceId ?? undefined;
  const rows = await db
    .select({
      id: agents.id,
      name: agents.name,
      title: agents.title,
      userId: agents.userId,
      workspaceId: agents.workspaceId,
      visibility: agents.visibility,
    })
    .from(agents)
    .where(
      and(
        buildWorkspaceWhere(
          { userId, workspaceId, callerAgentVisibility: shared ? 'public' : 'private' },
          agents,
        ),
        eq(agents.virtual, false),
        ne(agents.id, agentId),
        ids ? inArray(agents.id, ids) : undefined,
      ),
    )
    .orderBy(desc(agents.updatedAt), agents.id)
    .limit(ids?.length ?? AVAILABLE_AGENTS_LIMIT);
  // Check the same 'use' authority as child admission. Excluding virtual
  // agents above prevents access through a parent group's private members.
  const grantedPermissions =
    workspaceId && rows.length
      ? await resolveWorkspaceGrantedPermissions({ db, userId, workspaceId })
      : undefined;
  const allowed = await pMap(
    rows,
    async (meta) => {
      if (
        workspaceId &&
        !(await canPerformResourceAction({
          action: 'use',
          db,
          grantedPermissions,
          meta,
          resourceId: meta.id,
          resourceType: 'agent',
          userId,
          workspaceId,
        }))
      )
        return;
      return { id: meta.id, name: meta.name, title: meta.title };
    },
    { concurrency: 8 },
  );
  const byId = new Map(allowed.filter((item) => item !== undefined).map((item) => [item.id, item]));
  return (ids ?? rows.map((row) => row.id))
    .map((id) => byId.get(id))
    .filter((item) => item !== undefined);
}

/** Pin only the selected identifiers for this turn. Unrelated activity
 * cannot expand the visible roster or move an already-sent prefix. */
export async function agentDirectory(
  scope: DirectoryScope,
  agentId: string,
  shared: boolean,
  selection: Selection | undefined,
  tools: readonly Authority[],
) {
  if (!selection) return;
  const previous = selection.directory;
  selection.directory = undefined;
  if (
    !tools.some(
      (t) =>
        t.namespace === 'lobe-agent-management' &&
        t.apiName === 'callAgent' &&
        t.executor === 'child' &&
        t.scopes[0] === 'builtin' &&
        t.scopes[1] === 'builtin',
    )
  )
    return;
  const mentioned = selection.mentions.length > 0;
  const rows = await loadDirectory(
    scope,
    agentId,
    shared,
    mentioned ? selection.mentions : previous?.ids,
  );
  if (!rows.length) return;
  selection.directory = { ids: rows.map((r) => r.id), revision: sha256(canonical(rows)), shared };
  return toolMaterial(
    'agent-directory',
    'catalog',
    JSON.stringify({
      currentAgentId: agentId,
      ...(mentioned ? { mentionedAgents: rows } : { availableAgents: rows }),
    }),
  );
}

/** Ordinary turns skip this entirely. A turn with delegated identities
 * revalidates its bounded selection before model dispatch and on refresh. */
export async function directoryChanged(
  scope: DirectoryScope,
  agentId: string,
  selection?: Selection,
) {
  const prior = selection?.directory;
  if (!prior) return false;
  const rows = await loadDirectory(scope, agentId, prior.shared, prior.ids);
  return sha256(canonical(rows)) !== prior.revision;
}
