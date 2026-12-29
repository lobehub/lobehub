import { normalizeBuiltinToolIdentifier } from '@lobechat/types';

import { visitReplayNodes } from './contextReplayMessages';

const isLibrary = (source: string) => source.startsWith('knowledgeBase:');

/** Library tools answer these without quoting what a library holds. */
const LIBRARY_APIS = [
  'addFiles',
  'createKnowledgeBase',
  'deleteKnowledgeBase',
  'listKnowledgeBases',
  'removeFiles',
];

/**
 * The calls whose results cannot be text of a library, by the current identifier of the tool.
 * `true` stands for all calls of a tool. Wire-format literals: the tool packages are not importable
 * here.
 */
const CALLS_WITHOUT_LIBRARY_TEXT: Record<string, string[] | true> = {
  'builtin-calculator': true,
  'builtin-knowledge-base': LIBRARY_APIS,
  'builtin-user-interaction': true,
  'lobe-activator': true,
  'lobe-agent-documents': LIBRARY_APIS,
  'lobe-web-browsing': true,
};

/** Fields that hold retrieved text, a summary, or what somebody else wrote. */
const CARRIERS = [
  'chunksList',
  'columns',
  'compressedMessages',
  'council',
  'members',
  'messages',
  'pinnedMessages',
  'ragQuery',
  'ragQueryId',
  'ragRawQuery',
  'signalCallbacks',
  'taskDetail',
  'tasks',
];

const isFilled = (value: unknown) => (Array.isArray(value) ? value.length > 0 : !!value);

/** The call of an answer that was never stored has the name the model gets: `tool____api____type`. */
const nameOf = (call: unknown): { apiName?: unknown; identifier?: unknown } => {
  const { function: sent, ...named } = (call ?? {}) as {
    apiName?: unknown;
    function?: { name?: unknown };
    identifier?: unknown;
  };
  if (typeof sent?.name !== 'string') return named;
  const [identifier, apiName] = sent.name.split('____');
  return { apiName, identifier };
};

const isPlainCall = (call: unknown) => {
  const { apiName, identifier } = nameOf(call);
  if (typeof identifier !== 'string') return false;
  const id = normalizeBuiltinToolIdentifier(identifier);
  const apis = Object.hasOwn(CALLS_WITHOUT_LIBRARY_TEXT, id) && CALLS_WITHOUT_LIBRARY_TEXT[id];
  return apis === true || (!!apis && typeof apiName === 'string' && apis.includes(apiName));
};

/** Older messages have the injected context, a list of retrieved text included, in their content. */
export const hasBakedContext = (message: { content?: unknown }) =>
  JSON.stringify(message.content ?? '').includes('SYSTEM CONTEXT (NOT PART OF USER QUERY)');

/**
 * Whether a message can hold text of a library. Only what is known not to is told apart: the words
 * of the user, answers of the agent itself, and calls that quote no library. A search, a read, a
 * summary, another agent's work and any tool not listed above count as holding it.
 */
export const mayHoldLibraryText = (message: unknown, actorId?: string): boolean => {
  let holds = false;
  visitReplayNodes([message], (node) => {
    if (holds) return;
    const metadata = (node.metadata ?? {}) as { agentSender?: unknown; signal?: unknown };
    holds =
      CARRIERS.some((key) => isFilled(node[key])) ||
      !!metadata.agentSender ||
      !!metadata.signal ||
      [node.tools, node.tool_calls].some(
        (calls) => Array.isArray(calls) && !calls.every(isPlainCall),
      );
    if (holds) return;
    switch (node.role) {
      case 'user': {
        holds = hasBakedContext(node);
        return;
      }
      case 'assistant':
      case 'assistantGroup': {
        holds = !!node.agentId && node.agentId !== actorId;
        return;
      }
      case 'tool': {
        holds = !isPlainCall(node.plugin);
        return;
      }
      // A call, its result or a block of a grouped answer, judged with the message it is in.
      case undefined: {
        holds = node === message;
        return;
      }
      default: {
        holds = true;
      }
    }
  });
  return holds;
};

/**
 * Whether libraries that were deleted, and not merely closed to this caller, are all that was lost.
 * A host that cannot tell them apart answers nothing, and they count as closed.
 */
export const lostOnlyDeletedLibraries = async (
  revoked: string[],
  findDeletedSources?: (ids: string[]) => Promise<string[]>,
): Promise<boolean> => {
  if (!findDeletedSources || revoked.length === 0 || !revoked.every(isLibrary)) return false;
  const deleted = new Set(await findDeletedSources(revoked));
  return revoked.every((source) => deleted.has(source));
};
