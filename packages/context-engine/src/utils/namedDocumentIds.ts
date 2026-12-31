import { visitReplayNodes } from './contextReplayMessages';

const NAMED_ID = /[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}|(?:docs|file)_\w+/gi;

/**
 * Every document-like id in a text: a binding UUID (lower-cased, the form the database returns),
 * a `docs_` or a `file_` id (their case is significant).
 */
export const matchDocumentIds = (text: string): string[] => [
  ...new Set((text.match(NAMED_ID) ?? []).map((id) => (id.includes('_') ? id : id.toLowerCase()))),
];

/**
 * Document-like ids the tool calls and results among `messages` name.
 *
 * A tool can put a document's text into the conversation without the prompt ever listing the
 * document, and a search quotes it without a read being recorded. Tools identify what they
 * return, so the ids tell which documents the replies after them may depend on. Not every id is
 * a document of the agent (a knowledge-base page, an unrelated UUID); the host decides that.
 */
export const collectNamedDocumentIds = (messages: readonly unknown[]): string[] => {
  const parts: unknown[] = [];
  visitReplayNodes(messages, (node) => {
    if (node.role === 'tool') {
      const plugin = node.plugin as { arguments?: unknown } | undefined;
      parts.push(node.content, plugin?.arguments, node.pluginState);
    } else if (typeof node.apiName === 'string') {
      const result = node.result as { content?: unknown; state?: unknown } | undefined;
      parts.push(node.arguments, result?.content, result?.state);
    }
  });
  const ids = parts.flatMap((part) =>
    part ? matchDocumentIds(typeof part === 'string' ? part : JSON.stringify(part)) : [],
  );
  return [...new Set(ids)];
};
