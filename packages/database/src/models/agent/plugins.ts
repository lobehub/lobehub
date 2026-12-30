import { INBOX_SESSION_ID } from '@lobechat/const';
import { type AgentPluginEntry, type AgentPluginMode, getPluginMode } from '@lobechat/types';
import { TRPCError } from '@trpc/server';
import { and, eq, inArray, isNotNull, isNull, or, type SQL, sql } from 'drizzle-orm';

import { agents, agentSkills } from '../../schemas';
import type { LobeChatDatabase, Transaction } from '../../type';
import { normalizeWorkspaceId } from '../../utils/workspace';
import { type AgentModelContext } from './context';

export interface AgentPluginModeItem {
  agentId: string;
  /** Only the explicit states: an agent without an entry is `auto` and not listed. */
  mode: Exclude<AgentPluginMode, 'auto'>;
}

/**
 * `agents.plugins` mixes legacy bare identifiers with `{ identifier, mode }`
 * objects, so "carries the plugin" is one containment test per shape. Both
 * are plain `@>` checks a GIN index on `plugins` could serve.
 */
export const carriesPlugin = (identifier: string): SQL =>
  sql`(${agents.plugins} @> ${JSON.stringify([identifier])}::jsonb OR ${agents.plugins} @> ${JSON.stringify([{ identifier }])}::jsonb)`;

/** One `plugins[]` element (aliased `e`) that names `identifier`, in either shape. */
const isEntryFor = (identifier: string): SQL =>
  sql`(e.value = to_jsonb(${identifier}::text) OR (jsonb_typeof(e.value) = 'object' AND e.value->>'identifier' = ${identifier}))`;

/**
 * The caller's own LobeHub agents: created by them (not just visible in the
 * workspace), real agents plus the inbox, and not heterogeneous — external
 * runtimes (Claude Code, Codex, …) do not run plugins or skills.
 */
const ownPluginAgents = (ctx: AgentModelContext): SQL | undefined =>
  and(
    ctx.ownership(),
    eq(agents.userId, ctx.userId),
    or(isNull(agents.virtual), eq(agents.virtual, false), eq(agents.slug, INBOX_SESSION_ID)),
    sql`COALESCE(jsonb_typeof(${agents.agencyConfig}->'heterogeneousProvider'), '') <> 'object'`,
  );

/**
 * Which of the caller's agents carry a plugin or skill, and in which mode —
 * one query over `plugins`, instead of loading every agent's full config.
 */
export const listPluginModes = async (
  ctx: AgentModelContext,
  identifier: string,
): Promise<AgentPluginModeItem[]> => {
  const rows = await ctx.db
    .select({ id: agents.id, plugins: agents.plugins })
    .from(agents)
    .where(and(ownPluginAgents(ctx), carriesPlugin(identifier)));

  return rows.flatMap(({ id, plugins }) => {
    const mode = getPluginMode(plugins ?? undefined, identifier);
    return mode === 'auto' ? [] : [{ agentId: id, mode }];
  });
};

export interface AgentPluginModes {
  agentId: string;
  /** By plugin or skill identifier; one without an entry is `auto` and not listed. */
  modes: Record<string, Exclude<AgentPluginMode, 'auto'>>;
}

/** The explicit modes of every plugin and skill of the caller's agents, for a whole library. */
export const listAllPluginModes = async (ctx: AgentModelContext): Promise<AgentPluginModes[]> => {
  const rows = await ctx.db
    .select({ id: agents.id, plugins: agents.plugins })
    .from(agents)
    .where(and(ownPluginAgents(ctx), sql`jsonb_typeof(${agents.plugins}) = 'array'`));

  return rows.flatMap(({ id, plugins }) => {
    const entries = (plugins ?? []).flatMap((entry) => {
      const identifier = typeof entry === 'string' ? entry : entry.identifier;
      const mode = getPluginMode(plugins ?? undefined, identifier);
      return mode === 'auto' ? [] : [[identifier, mode] as const];
    });
    return entries.length > 0 ? [{ agentId: id, modes: Object.fromEntries(entries) }] : [];
  });
};

/**
 * Which of `identifiers` name a skill that left the library for one agent
 * (`AgentSkillRegistryModel.moveToAgent`), so no other agent can turn it on.
 *
 * The ones still in the library stay there until `tx` ends: the move locks the
 * same row, so it either waits and then sees the agent this transaction turned
 * the skill on for, or has finished and is reported here.
 */
export const findSkillsMovedToAgent = async (
  ctx: AgentModelContext,
  tx: Transaction,
  identifiers: string[],
): Promise<string[]> => {
  if (identifiers.length === 0) return [];
  const workspaceId = normalizeWorkspaceId(ctx.workspaceId);
  const scope = workspaceId
    ? eq(agentSkills.workspaceId, workspaceId)
    : and(eq(agentSkills.userId, ctx.userId), isNull(agentSkills.workspaceId));

  const library = await tx
    .select({ identifier: agentSkills.identifier })
    .from(agentSkills)
    .where(
      and(scope, isNull(agentSkills.ownerAgentId), inArray(agentSkills.identifier, identifiers)),
    )
    .for('share');
  const inLibrary = new Set(library.map((skill) => skill.identifier));
  // Tools and builtin skills have no row at all, and are not reported.
  const others = identifiers.filter((identifier) => !inLibrary.has(identifier));
  if (others.length === 0) return [];

  const libraryIdentifier = sql<string>`${agentSkills.forkedFrom}->>'identifier'`;
  const moved = await tx
    .select({ identifier: libraryIdentifier })
    .from(agentSkills)
    .where(
      and(
        scope,
        isNotNull(agentSkills.ownerAgentId),
        sql`${agentSkills.forkedFrom}->>'kind' = 'library'`,
        inArray(libraryIdentifier, others),
      ),
    );
  return moved.map((skill) => skill.identifier);
};

/**
 * Sets a plugin's mode on several agents in one statement, rewriting
 * `plugins` in the database so a concurrent write to another entry of the
 * same list is never overwritten by a stale client copy.
 *
 * - `auto` drops every entry for the identifier (absence is `auto`). Without
 *   `agentIds` it applies to every own agent carrying it: "remove from all".
 * - `pinned` / `disabled` rewrite the existing entry in place (a legacy string
 *   becomes an object) or append one; `agentIds` is required. Pinning a skill
 *   that meanwhile became another agent's own is refused.
 *
 * Returns the rows written with their new `plugins`.
 */
export const setPluginMode = async (
  ctx: AgentModelContext,
  identifier: string,
  mode: AgentPluginMode,
  agentIds?: string[],
): Promise<{ id: string; plugins: AgentPluginEntry[] }[]> => {
  if (agentIds?.length === 0) return [];
  if (mode !== 'auto' && !agentIds) throw new Error('setPluginMode: agentIds is required');

  const current = sql`CASE WHEN jsonb_typeof(${agents.plugins}) = 'array' THEN ${agents.plugins} ELSE '[]'::jsonb END`;

  const next =
    mode === 'auto'
      ? sql`(SELECT coalesce(jsonb_agg(e.value ORDER BY e.ord), '[]'::jsonb)
             FROM jsonb_array_elements(${current}) WITH ORDINALITY AS e(value, ord)
             WHERE NOT ${isEntryFor(identifier)})`
      : sql`CASE WHEN ${carriesPlugin(identifier)}
          THEN (SELECT jsonb_agg(
                  CASE WHEN NOT ${isEntryFor(identifier)} THEN e.value
                       WHEN jsonb_typeof(e.value) = 'object' THEN e.value || jsonb_build_object('mode', ${mode}::text)
                       ELSE jsonb_build_object('identifier', e.value, 'mode', ${mode}::text) END
                  ORDER BY e.ord)
                FROM jsonb_array_elements(${current}) WITH ORDINALITY AS e(value, ord))
          ELSE ${current} || jsonb_build_array(jsonb_build_object('identifier', ${identifier}::text, 'mode', ${mode}::text))
        END`;

  const write = (db: LobeChatDatabase | Transaction) =>
    db
      .update(agents)
      .set({ plugins: next as unknown as AgentPluginEntry[] })
      .where(
        and(
          ownPluginAgents(ctx),
          agentIds ? inArray(agents.id, agentIds) : undefined,
          // Removing touches only rows that carry the plugin.
          mode === 'auto' ? carriesPlugin(identifier) : undefined,
        ),
      )
      .returning({ id: agents.id, plugins: agents.plugins });

  const rows =
    mode === 'pinned'
      ? await ctx.db.transaction(async (tx) => {
          const moved = await findSkillsMovedToAgent(ctx, tx, [identifier]);
          if (moved.length > 0)
            throw new TRPCError({
              code: 'CONFLICT',
              message: 'This skill is no longer in the library: it became one agent’s own.',
            });
          return write(tx);
        })
      : await write(ctx.db);

  return rows.map(({ id, plugins }) => ({ id, plugins: (plugins ?? []) as AgentPluginEntry[] }));
};

/**
 * Removes a plugin or skill from every agent of the library's scope: all agents of the workspace,
 * other members' private ones and trashed ones included, or the personal agents outside one. Used
 * once the library no longer holds the skill, so a later install starts from the default instead
 * of switching itself back on. Not an edit of the agents: `updatedAt` is kept, so they keep their
 * place in recent lists.
 */
export const removePluginFromLibraryAgents = async (
  ctx: AgentModelContext,
  identifier: string,
): Promise<void> => {
  const workspaceId = normalizeWorkspaceId(ctx.workspaceId);
  await ctx.db
    .update(agents)
    .set({
      plugins: sql`(SELECT coalesce(jsonb_agg(e.value ORDER BY e.ord), '[]'::jsonb)
             FROM jsonb_array_elements(${agents.plugins}) WITH ORDINALITY AS e(value, ord)
             WHERE NOT ${isEntryFor(identifier)})` as unknown as AgentPluginEntry[],
      updatedAt: sql`${agents.updatedAt}` as unknown as Date,
    })
    .where(
      and(
        workspaceId
          ? eq(agents.workspaceId, workspaceId)
          : and(isNull(agents.workspaceId), eq(agents.userId, ctx.userId)),
        carriesPlugin(identifier),
      ),
    );
};
