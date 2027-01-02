import { type DynamicInterventionResolver, normalizeBuiltinToolIdentifier } from '@lobechat/types';

export const ACTIVATE_TOOLS_AUDIT = 'activateToolsAudit';

const TOOL_NAME_SEPARATOR = '____';

type ManifestMap = Record<string, { api?: { name: string }[] } | undefined>;

const pluginIdOf = (identifier: string) => identifier.split(TOOL_NAME_SEPARATOR)[0];

/**
 * Builtins whose activation needs no approval. Their APIs only read or compute,
 * or ask for approval when they are called. The knowledge base is the deliberate
 * exception: writing into a library runs without approval, only deleting one asks.
 * `dynamicInterventionAudits.test.ts` in `@lobechat/builtin-tools` lists every
 * API that runs unasked, so a new one has to be reviewed there.
 */
export const APPROVAL_FREE_TOOL_IDS: readonly string[] = [
  'builtin-calculator',
  'builtin-knowledge-base',
  'builtin-skill-store',
];

/** The documents tool. Runs that merge the knowledge base into it have no separate one. */
const DOCUMENTS_TOOL_ID = 'lobe-agent-documents';

/**
 * Whether the documents tool of this run is the merged knowledge base tool. It
 * keeps one identifier either way, so the manifest the run would activate tells.
 */
const isMergedKnowledgeBase = (identifier: string, manifestMap?: ManifestMap) =>
  identifier === DOCUMENTS_TOOL_ID &&
  !!manifestMap?.[identifier]?.api?.some(({ name }) => name === 'searchKnowledgeBase');

// An identifier that names no tool may still open a skill by name, so only a
// request made entirely of tools the run already offers or of approval-free
// builtins skips the approval. The latter match by exact identifier: a prefix
// could belong to a third-party plugin. A model may copy the name a builtin had
// before its rename from the history, and activation accepts it.
export const activateToolsAudit: DynamicInterventionResolver = async (toolArgs, metadata) => {
  const identifiers: unknown = toolArgs?.identifiers;
  if (!Array.isArray(identifiers) || identifiers.length === 0) return true;

  const enabled = new Set<string>(metadata?.enabledToolIds ?? []);
  return !identifiers.every(
    (identifier) =>
      typeof identifier === 'string' &&
      (APPROVAL_FREE_TOOL_IDS.includes(normalizeBuiltinToolIdentifier(identifier)) ||
        isMergedKnowledgeBase(identifier, metadata?.manifestMap) ||
        enabled.has(identifier) ||
        enabled.has(pluginIdOf(identifier))),
  );
};
