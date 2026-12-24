import { builtinSkills } from '@lobechat/builtin-skills';
import {
  type AgentPluginEntry,
  parsePlatformAgentSlug,
  type PlatformAgentDefinition,
} from '@lobechat/types';
import debug from 'debug';
import pMap from 'p-map';

import { getPlatformAgentDefinition } from '@/business/server/platformAgents';

const log = debug('lobe-agent:platform-agent');

const builtinSkillIds = new Set(builtinSkills.map((skill) => skill.identifier));

/**
 * Fields a platform agent's definition owns: the user cannot change them
 * through the normal agent update path, and every read replaces the row's
 * values with the definition's.
 */
export const PLATFORM_AGENT_LOCKED_FIELDS = [
  'avatar',
  'backgroundColor',
  'description',
  'editorData',
  'openingMessage',
  'openingQuestions',
  'plugins',
  'systemRole',
  'tags',
  'title',
] as const;

/**
 * The definition of the platform agent a row's slug points at, or `undefined`
 * for an ordinary agent and for a platform agent the deployment no longer
 * offers (disabled, unpublished). A failed lookup also resolves to
 * `undefined`: the row then loads with its own values rather than breaking.
 */
export const resolvePlatformAgentDefinition = async (
  slug?: string | null,
): Promise<PlatformAgentDefinition | undefined> => {
  const id = parsePlatformAgentSlug(slug);
  if (!id) return undefined;

  try {
    return await getPlatformAgentDefinition(id);
  } catch (error) {
    log('failed to load platform agent %s: %O', id, error);
    return undefined;
  }
};

/**
 * The `plugins` a platform agent runs with: its builtin tools pinned, plus the
 * builtin skills it lists turned on (`auto`). Platform skills are not builtin
 * here; they reach the run through the business skill decision instead
 * (`agentSkillIds`).
 */
export const getPlatformAgentPlugins = (
  definition: PlatformAgentDefinition,
): AgentPluginEntry[] => {
  const plugins: AgentPluginEntry[] = [...(definition.plugins ?? [])];
  for (const id of definition.skills ?? []) {
    if (builtinSkillIds.has(id) && !plugins.includes(id))
      plugins.push({ identifier: id, mode: 'auto' });
  }
  return plugins;
};

/**
 * Lay a platform agent's definition over the user's row. Identity, system role,
 * tools and opening messages always come from the definition; model and
 * provider only when the row has none, since the user may pick their own.
 */
export const overlayPlatformAgentDefinition = <T extends Record<string, any>>(
  row: T,
  definition: PlatformAgentDefinition | undefined,
): T => {
  if (!definition) return row;

  const next: Record<string, any> = {
    ...row,
    avatar: definition.avatar,
    backgroundColor: definition.backgroundColor ?? row.backgroundColor ?? null,
    description: definition.description,
    // The prompt editor prefers `editorData` over `systemRole`; drop the row's
    // so the editor shows the definition's system role.
    editorData: null,
    openingMessage: definition.openingMessage ?? null,
    openingQuestions: definition.openingQuestions ?? [],
    plugins: getPlatformAgentPlugins(definition),
    systemRole: definition.systemRole,
    tags: definition.tags ?? [],
    title: definition.title,
  };
  if (!row.model && definition.model) next.model = definition.model;
  if (!row.provider && definition.provider) next.provider = definition.provider;

  return next as T;
};

/** {@link overlayPlatformAgentDefinition} for a row read from the database. */
export const applyPlatformAgentOverlay = async <T extends { slug?: string | null }>(
  row: T,
): Promise<T> => {
  if (!parsePlatformAgentSlug(row.slug)) return row;
  return overlayPlatformAgentDefinition(row, await resolvePlatformAgentDefinition(row.slug));
};

/**
 * Overlay only the identity (title, description, avatar, background color) on
 * a list of agent rows, e.g. sidebar entries. One lookup per distinct platform
 * agent.
 */
export const applyPlatformAgentIdentityOverlay = async <
  T extends {
    avatar?: unknown;
    backgroundColor?: string | null;
    description?: string | null;
    slug?: string | null;
    title?: string | null;
  },
>(
  rows: T[],
): Promise<T[]> => {
  const slugs = [
    ...new Set(rows.map((row) => row.slug).filter((slug) => parsePlatformAgentSlug(slug))),
  ];
  if (slugs.length === 0) return rows;

  const definitions = new Map(
    await pMap(slugs, async (slug) => [slug, await resolvePlatformAgentDefinition(slug)] as const, {
      concurrency: 5,
    }),
  );

  return rows.map((row) => {
    const definition = row.slug ? definitions.get(row.slug) : undefined;
    if (!definition) return row;
    return {
      ...row,
      avatar: definition.avatar,
      backgroundColor: definition.backgroundColor ?? row.backgroundColor ?? null,
      description: definition.description,
      title: definition.title,
    };
  });
};

/** The `skills` of the platform agent a row's slug points at; empty for any other agent. */
export const resolvePlatformAgentSkillIds = async (slug?: string | null): Promise<string[]> =>
  (await resolvePlatformAgentDefinition(slug))?.skills ?? [];

/**
 * Drop the fields a platform agent's definition owns from a config patch, so
 * the normal update path cannot change them. Model, provider, chat config and
 * everything else stay writable.
 */
export const stripPlatformAgentLockedFields = <T extends Record<string, any>>(value: T): T => {
  const next: Record<string, any> = { ...value };
  for (const field of PLATFORM_AGENT_LOCKED_FIELDS) delete next[field];
  return next as T;
};
