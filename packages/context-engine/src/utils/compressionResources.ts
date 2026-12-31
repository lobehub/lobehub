import type { CompressionResources, UIChatMessage } from '@lobechat/types';

import { safeParseJSON } from './safeParseJSON';

/**
 * Most entries kept per list. Lists keep the newest entries: a long run touches
 * hundreds of files, and the ones touched last are the ones the next step needs.
 */
export const COMPRESSION_RESOURCE_LIMITS: Record<keyof CompressionResources, number> = {
  modifiedFiles: 20,
  readFiles: 20,
  skills: 10,
  urls: 15,
};

/** An entry longer than this is not a usable path or URL (e.g. a data URL). */
const MAX_ENTRY_LENGTH = 512;

type ResourceKind = keyof CompressionResources;

interface ResourceRef {
  kind: ResourceKind;
  value: unknown;
}

const BROWSER_EXTRACTORS: Record<string, (args: any) => ResourceRef[]> = {
  navigate: (args) => [{ kind: 'urls', value: args.url }],
};

/**
 * Tool arguments that name a resource, per `identifier` → `apiName`. Literal
 * copies of the builtin tool manifests (`lobe-local-system`, `lobe-cloud-sandbox`,
 * `lobe-web-browsing`, `builtin-browser`): context-engine does not depend on the
 * tool packages. Searches, listings, commands and deletions are left out — they
 * name no single resource worth re-reading.
 */
const ARGUMENT_EXTRACTORS: Record<string, Record<string, (args: any) => ResourceRef[]>> = {
  'builtin-browser': BROWSER_EXTRACTORS,
  // Calls saved before the rename.
  'lobe-browser': BROWSER_EXTRACTORS,
  'lobe-cloud-sandbox': {
    editFile: (args) => [{ kind: 'modifiedFiles', value: args.path }],
    moveFiles: (args) =>
      (Array.isArray(args.operations) ? args.operations : []).map((operation: any) => ({
        kind: 'modifiedFiles' as const,
        value: operation?.destination,
      })),
    readFile: (args) => [{ kind: 'readFiles', value: args.path }],
    writeFile: (args) => [{ kind: 'modifiedFiles', value: args.path }],
  },
  'lobe-local-system': {
    editFile: (args) => [{ kind: 'modifiedFiles', value: args.file_path }],
    moveFiles: (args) =>
      (Array.isArray(args.items) ? args.items : []).map((item: any) => ({
        kind: 'modifiedFiles' as const,
        value: item?.newPath,
      })),
    readFile: (args) => [{ kind: 'readFiles', value: args.path }],
    writeFile: (args) => [{ kind: 'modifiedFiles', value: args.path }],
  },
  'lobe-web-browsing': {
    crawlMultiPages: (args) =>
      (Array.isArray(args.urls) ? args.urls : []).map((url: unknown) => ({
        kind: 'urls' as const,
        value: url,
      })),
    crawlSinglePage: (args) => [{ kind: 'urls', value: args.url }],
  },
};

/**
 * Skill activations, as `extractActivatedSkillsFromMessages` in
 * `@lobechat/agent-runtime` reads them: the activation state names the skill
 * only when it succeeded.
 */
const SKILL_IDENTIFIERS = new Set(['builtin-skills', 'lobe-skills', 'lobe-activator']);

const skillRefs = (apiName: string | undefined, state: any): ResourceRef[] => {
  if (apiName === 'activateSkill') return [{ kind: 'skills', value: state?.name }];
  if (apiName === 'activateTools' && Array.isArray(state?.activatedSkills))
    return state.activatedSkills.map((skill: any) => ({ kind: 'skills', value: skill?.name }));
  return [];
};

/** Only a call that ran and was not refused points at something real. */
const succeeded = (message: UIChatMessage) => {
  if (message.pluginError) return false;
  const status = message.pluginIntervention?.status;
  return !status || status === 'approved' || status === 'none';
};

/**
 * Line breaks, control characters and angle brackets are refused: entries come
 * from tool arguments (a crafted URL, say) and are rendered one per line inside
 * `<earlier_resources>`, so they must not be able to end the block or add lines.
 */
// oxlint-disable-next-line no-control-regex
const UNSAFE_ENTRY = /[\u0000-\u001F\u007F<>]/;

const isUsableEntry = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.trim().length > 0 &&
  value.length <= MAX_ENTRY_LENGTH &&
  !UNSAFE_ENTRY.test(value);

/** Append `value`, moving a repeated entry to the end so the list stays ordered by last use. */
const appendRecent = (list: string[], value: string) => {
  const index = list.indexOf(value);
  if (index !== -1) list.splice(index, 1);
  list.push(value);
};

const finalize = (lists: Record<ResourceKind, string[]>): CompressionResources | undefined => {
  const capped = (kind: ResourceKind) => lists[kind].slice(-COMPRESSION_RESOURCE_LIMITS[kind]);
  // A file both read and modified is listed once, as modified. Compare against the
  // modified files that survive the cap, so a file dropped from that list stays
  // listed as read.
  const modifiedFiles = capped('modifiedFiles');
  const modified = new Set(modifiedFiles);
  const normalized: Record<ResourceKind, string[]> = {
    modifiedFiles,
    readFiles: lists.readFiles
      .filter((file) => !modified.has(file))
      .slice(-COMPRESSION_RESOURCE_LIMITS.readFiles),
    skills: capped('skills'),
    urls: capped('urls'),
  };

  const result: CompressionResources = {};
  for (const kind of Object.keys(COMPRESSION_RESOURCE_LIMITS) as ResourceKind[]) {
    if (normalized[kind].length > 0) result[kind] = normalized[kind];
  }
  return Object.keys(result).length > 0 ? result : undefined;
};

const emptyLists = (): Record<ResourceKind, string[]> => ({
  modifiedFiles: [],
  readFiles: [],
  skills: [],
  urls: [],
});

/**
 * Collect the files, URLs and skills that the messages being compressed used
 * through successful tool calls, merged after the resources of the summaries
 * they supersede (oldest first).
 *
 * Reads flat `tool` rows, the shape `messagesToSummarize` has. Pass the messages
 * after revoked document reads were withheld, so nothing the user can no longer
 * access is listed.
 */
export const collectCompressionResources = (
  messages: UIChatMessage[],
  previous: (CompressionResources | null | undefined)[] = [],
): CompressionResources | undefined => {
  // Capped only in `finalize`, so read/modified de-duplication sees every entry.
  const lists = emptyLists();
  const add = (refs: ResourceRef[]) => {
    for (const ref of refs)
      if (isUsableEntry(ref.value)) appendRecent(lists[ref.kind], ref.value.trim());
  };

  for (const resources of previous) {
    if (!resources) continue;
    for (const kind of Object.keys(COMPRESSION_RESOURCE_LIMITS) as ResourceKind[]) {
      const values = resources[kind];
      if (Array.isArray(values)) add(values.map((value) => ({ kind, value })));
    }
  }

  for (const message of messages) {
    if (message.role !== 'tool' || !message.plugin || !succeeded(message)) continue;
    const { apiName, arguments: rawArguments, identifier } = message.plugin;

    if (SKILL_IDENTIFIERS.has(identifier)) {
      add(skillRefs(apiName, message.pluginState));
      continue;
    }

    const extract = ARGUMENT_EXTRACTORS[identifier]?.[apiName];
    if (!extract) continue;
    const args = safeParseJSON(rawArguments);
    if (!args || typeof args !== 'object') continue;
    add(extract(args));
  }

  return finalize(lists);
};

const section = (title: string, values?: string[]) =>
  values?.length ? `${title}\n${values.map((value) => `- ${value}`).join('\n')}` : undefined;

/**
 * Render the resources for the model, next to the summary it belongs to. The
 * wording is fixed so the rendered block stays byte-stable across requests.
 */
export const formatCompressionResources = (resources?: CompressionResources | null) => {
  if (!resources) return '';

  const sections = [
    section('Files read:', resources.readFiles),
    section('Files modified:', resources.modifiedFiles),
    section('Web pages:', resources.urls),
    section(
      'Skills activated (their instructions are no longer in context; activate a skill again only if the next step needs its detailed instructions):',
      resources.skills,
    ),
  ].filter(Boolean);
  if (sections.length === 0) return '';

  return `<earlier_resources>
The earlier history used these resources; their contents are no longer in context. Re-read one only when the next step depends on its exact current contents.

${sections.join('\n\n')}
</earlier_resources>`;
};
