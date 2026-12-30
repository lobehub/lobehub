import type { DocumentCommentItem } from '@lobechat/types';
import type { TFunction } from 'i18next';

import { formatReferDocumentTag } from '@/features/ChatInput/InputEditor/ReferDocument/referDocumentTag';

/** Long enough for an agent to find the run, short enough to read in the input. */
const QUOTE_MAX_LENGTH = 160;

export interface HandoffThread {
  replies: DocumentCommentItem[];
  root: DocumentCommentItem;
}

/** The quote on one line: the input makes a paragraph of every line it is given. */
const quoteLine = (quote: string) => {
  const characters = [...quote.replaceAll(/\s+/g, ' ').trim()];
  if (characters.length <= QUOTE_MAX_LENGTH) return characters.join('');
  const half = Math.floor(QUOTE_MAX_LENGTH / 2);
  return `${characters.slice(0, half).join('')}…${characters.slice(-half).join('')}`;
};

/** A mention by its name only: here it is quoted text and must not notify anyone. */
const commentText = (comment: DocumentCommentItem) =>
  comment.content.trim().replaceAll(/<mention name="([^"]*)"[^>]*\/>/g, '@$1');

interface CommentedDocument {
  /** Set for a document of the conversation's agent, which reads it from its reference chip. */
  agentDocumentId?: string;
  title: string;
  url?: string;
}

/** The document as the agent can open it: a reference, or a link when it is not the agent's. */
const documentReference = ({ agentDocumentId, title, url }: CommentedDocument) => {
  if (agentDocumentId) return formatReferDocumentTag(agentDocumentId, title);
  const name = title.replaceAll(/[[\]]/g, '');
  return url ? `[${name}](${url})` : name;
};

/**
 * What goes into the input: the document, then one numbered item per thread, those on the body
 * in reading order first. Names are given once more than one person speaks.
 */
export const buildHandoffMessage = (
  threads: HandoffThread[],
  { myId, t, ...document }: CommentedDocument & { myId?: string; t: TFunction<'chat'> },
) => {
  const header = t('agentDocument.comment.message.header', {
    count: threads.length,
    document: documentReference(document),
  });
  const said = (comment: DocumentCommentItem, named: boolean) => {
    const text = commentText(comment);
    const author = comment.author.fullName || comment.author.username;
    return named && author ? t('agentDocument.comment.message.said', { name: author, text }) : text;
  };
  const start = ({ root }: HandoffThread) => root.selectionAnchor?.start ?? Infinity;
  const items = threads
    .toSorted((a, b) => (start(a) === start(b) ? 0 : start(a) - start(b)))
    .flatMap(({ replies, root }, index) => {
      const spoken = replies.filter((reply) => !reply.deletedAt);
      const named = [root, ...spoken].some((comment) => comment.authorUserId !== myId);
      const quote = root.selectionAnchor && quoteLine(root.selectionAnchor.quote);
      const options = { index: index + 1, text: root.deletedAt ? '' : said(root, named) };
      return [
        quote
          ? t('agentDocument.comment.message.onRun', { ...options, quote })
          : t('agentDocument.comment.message.onPage', options),
        ...spoken.map((reply) => `- ${said(reply, named)}`),
      ];
    });
  return [header, ...items].join('\n');
};
