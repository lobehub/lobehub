import { create } from '@bufbuild/protobuf';
import { extractActivatedToolIdsFromMessages } from '@lobechat/agent-runtime';
import { ActivatorApiName, LobeActivatorIdentifier } from '@lobechat/builtin-tool-activator';
import {
  ActivatorExecutionRuntime,
  type ToolManifestInfo,
} from '@lobechat/builtin-tool-activator/executionRuntime';
import type { BuiltinServerRuntimeOutput } from '@lobechat/types';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';

import { messagePlugins, messages } from '@/database/schemas';
import { notTrashed } from '@/database/utils/softDelete';
import {
  type Material,
  type ToolDefinition,
  ToolDefinitionSchema,
} from '@/server/modules/AgentLoop/proto/plan_pb';

import type { ToolDiscoveryResult } from '../aiAgent/pipeline/toolDiscovery';
import type { PlanDeps, PlanTurn } from './plan';
import { version } from './sources';
import { readThread, threadedSpine } from './threadScope';

const activate = ActivatorApiName.activateTools;
const search = 'searchTools';
const pageSize = 32;
const activateSchema = z.object({
  identifiers: z.array(z.string().trim().min(1).max(512)).min(1).max(64),
  reason: z.string().max(4096),
});
const searchSchema = z.object({
  query: z.string().trim().max(256),
  offset: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).default(0),
});

export interface Activation {
  apiName: string;
  argumentsJson: string;
  callId?: string;
  changed?: boolean;
  result?: BuiltinServerRuntimeOutput;
}

export function isCatalogTool(tool: ToolDefinition) {
  return (
    tool.namespace === LobeActivatorIdentifier &&
    tool.executor === 'adapter' &&
    tool.scopes[0] === 'builtin' &&
    tool.scopes[1] === 'builtin' &&
    (tool.apiName === activate || tool.apiName === search)
  );
}

/** The turn setup query can contain siblings. Its selected parent, never
 * chronological order, determines which activation hints belong to this send. */
export function selectedHistory<T extends PlanTurn>(turn: T) {
  const history = turn.priorMessages;
  if (!history?.length) return turn;
  const byId = new Map(history.map((row) => [row.id, row]));
  const selected: typeof history = [];
  let id = turn.priorHeadId;
  while (id) {
    const message = byId.get(id);
    if (!message) {
      // What was summarized is no longer loaded, only its group. That still
      // lists the tools and skills the summarized messages activated.
      selected.push(...history.filter((row) => row.role === 'compressedGroup').reverse());
      break;
    }
    byId.delete(id);
    selected.push(message);
    id = message.parentId;
  }
  return { ...turn, priorMessages: selected.reverse() };
}

const activeState = z.object({
  activatedTools: z.array(z.object({ identifier: z.string().min(1) })),
});

/** Historical results are selection hints, never a grant. In a workspace
 * another member can use the same bare identifier for a different personal
 * installation. Restore only actions belonging to this caller. Explicit
 * parents may also skip the regular anchor query entirely. */
export async function historicalToolIds(
  scope: Pick<PlanDeps, 'db' | 'userId' | 'workspaceId'>,
  turn: PlanTurn,
  threadId?: string | null,
) {
  if (!turn.priorHeadId) return;
  if (turn.priorMessages && !threadId) {
    const ids = extractActivatedToolIdsFromMessages(turn.priorMessages)?.filter(
      (id) => typeof id === 'string' && !!id,
    );
    if (!scope.workspaceId || !ids?.length) return ids;
  }
  const { db, userId, workspaceId } = scope;
  // User content is prepared before its row is inserted. Anchor the walk at
  // the actual selected parent, crossing only a verified new thread edge.
  let sourceOnly = false;
  let selectedThread = threadId;
  if (threadId) {
    const thread = await readThread(db, scope, turn.topicId, threadId);
    if (thread.source === turn.priorHeadId) {
      if (thread.type !== 'continuation' && thread.type !== 'standalone') return;
      sourceOnly = thread.type === 'standalone';
      selectedThread = thread.parent;
    }
  }
  const where = and(
    eq(messages.topicId, turn.topicId),
    isNull(messages.threadId),
    notTrashed(messages.isDeleted),
    workspaceId
      ? eq(messages.workspaceId, workspaceId)
      : and(eq(messages.userId, userId), isNull(messages.workspaceId)),
  );
  const chain = selectedThread
    ? threadedSpine(
        { ...scope, topicId: turn.topicId },
        selectedThread,
        turn.priorHeadId,
        sourceOnly,
      )
    : sourceOnly
      ? sql`SELECT id FROM ${messages} WHERE ${where} AND id=${turn.priorHeadId}`
      : sql`WITH RECURSIVE ancestors(id,parent_id) AS (
         SELECT id,parent_id FROM ${messages} WHERE ${where} AND id=${turn.priorHeadId}
         UNION
         SELECT messages.id,messages.parent_id FROM ${messages}
           JOIN ancestors ON messages.id=ancestors.parent_id WHERE ${where}
       ) SELECT id FROM ancestors`;
  const rows = await db
    .select({ state: messagePlugins.state })
    .from(messagePlugins)
    .innerJoin(sql`(${chain}) a`, sql`a.id=${messagePlugins.id}`)
    .where(
      and(
        eq(messagePlugins.userId, userId),
        workspaceId
          ? eq(messagePlugins.workspaceId, workspaceId)
          : isNull(messagePlugins.workspaceId),
        eq(messagePlugins.identifier, LobeActivatorIdentifier),
        eq(messagePlugins.apiName, activate),
      ),
    );
  const ids = new Set<string>();
  for (const row of rows) {
    const parsed = activeState.safeParse(row.state);
    if (parsed.success) for (const tool of parsed.data.activatedTools) ids.add(tool.identifier);
  }
  return ids.size ? [...ids].sort() : undefined;
}

interface DiscoveryPool {
  deferred: Set<string>;
  discovery: ToolDiscoveryResult;
}

export function withDiscoverableTools(
  result: ToolDiscoveryResult,
  turn: PlanTurn,
  restricted: boolean,
): DiscoveryPool {
  const deferred = new Set<string>();
  const unchanged = { discovery: result, deferred };
  const primary = new Set(result.toolsResult?.enabledToolIds);
  if (
    restricted ||
    !result.toolsEngine ||
    !primary.has(LobeActivatorIdentifier) ||
    result.toolManifestMap[LobeActivatorIdentifier]?.type !== 'builtin'
  )
    return unchanged;
  const toolIds = Object.keys(result.toolManifestMap)
    .filter((id) => !primary.has(id))
    .sort();
  if (!toolIds.length) return unchanged;
  const allowed = result.toolsEngine.generateToolsDetailed({
    model: turn.model,
    provider: turn.provider,
    toolIds,
    skipDefaultTools: true,
    context: { isExplicitActivation: true },
  });
  // The first occurrence of every wire name belongs to the original
  // invocation. A same-name candidate can never replace its binding.
  const claimed = new Set((result.tools ?? []).map((t) => t?.function?.name));
  const extras = (allowed.tools ?? []).filter((item) => {
    const name = item.function?.name;
    if (!name || claimed.has(name)) return false;
    claimed.add(name);
    deferred.add(name);
    return true;
  });
  if (!extras.length) return unchanged;
  return { deferred, discovery: { ...result, tools: [...(result.tools ?? []), ...extras] } };
}

function manifests(tools: ToolDefinition[], discovery: ToolDiscoveryResult) {
  const result = new Map<string, ToolManifestInfo>();
  for (const tool of tools) {
    const manifest = discovery.toolManifestMap[tool.namespace];
    let row = result.get(tool.namespace);
    if (!row) {
      row = {
        identifier: tool.namespace,
        name: manifest?.meta?.title || tool.namespace,
        avatar: manifest?.meta?.avatar,
        systemRole: manifest?.systemRole,
        type: manifest?.type ?? tool.sourceType,
        apiDescriptions: [],
      };
      result.set(row.identifier, row);
    }
    row.apiDescriptions.push({ name: tool.apiName, description: tool.description });
  }
  return [...result.values()];
}

function searchTool(rows: ToolManifestInfo[]) {
  const body = {
    namespace: LobeActivatorIdentifier,
    apiName: search,
    target: LobeActivatorIdentifier,
    name: LobeActivatorIdentifier + '____' + search,
    description:
      'Search available tools by identifier or API name, then use activateTools with the chosen identifiers. Empty query lists every match in pages.',
    schemaJson: JSON.stringify({
      type: 'object',
      required: ['query'],
      properties: {
        query: { type: 'string', maxLength: 256 },
        offset: { type: 'integer', minimum: 0 },
      },
    }),
    executor: 'adapter',
    scopes: ['builtin', 'builtin'],
    readOnly: true,
    approvalRequired: false,
    waitInTurn: true,
    timeoutMs: 120000n,
  };
  return create(ToolDefinitionSchema, { ...body, version: version([body, rows]) });
}

function findTools(entries: ToolManifestInfo[], input: unknown): BuiltinServerRuntimeOutput {
  const parsed = searchSchema.safeParse(input);
  if (!parsed.success)
    return { success: false, content: 'Provide a search query and a nonnegative offset.' };
  const { query, offset } = parsed.data;
  const term = query.toLowerCase();
  const matches = entries.filter(
    (row) =>
      row.identifier.toLowerCase().includes(term) ||
      row.apiDescriptions.some((api) => api.name.toLowerCase().includes(term)),
  );
  const items = matches.slice(offset, offset + pageSize).map((row) => ({
    identifier: row.identifier,
    apis: row.apiDescriptions
      .filter((api) => api.name.toLowerCase().includes(term))
      .slice(0, 6)
      .map((api) => api.name),
  }));
  return {
    success: true,
    content: JSON.stringify({
      items,
      nextOffset: offset + items.length < matches.length ? offset + items.length : undefined,
    }),
  };
}

function parsedInput(input: string): unknown {
  try {
    return JSON.parse(input);
  } catch {
    return undefined;
  }
}

/** Only an exact, executable API from the narrowed manifest may join the
 * directory. Nothing from the deferred set enters the callable tool list or
 * Code Mode proxy set before activation. */
export async function selectActivatedTools(
  eligible: ToolDefinition[],
  pool: DiscoveryPool,
  grants: { activatedToolIds?: string[] },
  _materials: Material[],
  request?: Activation,
) {
  const { discovery, deferred } = pool;
  const primary = eligible.filter((tool) => !deferred.has(tool.name));
  const activator = primary.find((tool) => isCatalogTool(tool) && tool.apiName === activate);
  if (!activator) {
    grants.activatedToolIds = undefined;
    return primary;
  }
  const candidates = eligible.filter(
    (tool) =>
      deferred.has(tool.name) &&
      Object.hasOwn(discovery.toolManifestMap, tool.namespace) &&
      discovery.toolManifestMap[tool.namespace]?.api?.some(
        (entry: { name: string }) => entry.name === tool.apiName,
      ),
  );
  // A bare API can resolve to a different installation on a different
  // route. Invalidate any pending approval before it can bind to that name.
  activator.version = version([
    String(activator.version),
    candidates.map((t) => [t.name, String(t.version)]),
  ]);
  const known = new Set(candidates.map((t) => t.namespace));
  const active = new Set((grants.activatedToolIds ?? []).filter((id) => known.has(id)));
  const applied = new Set([...primary.map((tool) => tool.namespace), ...active]);
  const entries = manifests(candidates, discovery);
  if (request) {
    const input = parsedInput(request.argumentsJson);
    if (request.apiName === search)
      request.result = findTools(
        entries.filter((row) => !active.has(row.identifier)),
        input,
      );
    else {
      const parsed = activateSchema.safeParse(input);
      if (!parsed.success)
        request.result = {
          success: false,
          content: 'Provide tool identifiers and a reason for activation.',
        };
      else {
        const all = manifests([...primary, ...candidates], discovery);
        const runtime = new ActivatorExecutionRuntime({
          service: {
            getActivatedToolIds: () => [...applied],
            getToolManifests: async (ids) => all.filter((entry) => ids.includes(entry.identifier)),
            listToolManifests: async () => all,
            markActivated: (ids) => {
              for (const id of ids)
                if (known.has(id) && !active.has(id)) {
                  active.add(id);
                  request.changed = true;
                }
            },
          },
        });
        request.result = await runtime.activateTools(parsed.data);
      }
    }
  }
  grants.activatedToolIds = active.size ? [...active] : undefined;
  const tools = [...primary, ...candidates.filter((t) => active.has(t.namespace))];
  // The activator can search a large directory even after its last activation.
  // Keep its definition stable. MessagesEngine owns the full available_tools catalogue.
  if (entries.length > pageSize) tools.push(searchTool(entries));
  return tools;
}
