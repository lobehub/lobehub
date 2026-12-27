import type { TFunction } from 'i18next';

import { formatReferDocumentTag } from '@/features/ChatInput/InputEditor/ReferDocument/referDocumentTag';

import type { DocumentAnnotation } from './store';

/** Long enough for an Agent to find the run, short enough to read in the input. */
const QUOTE_MAX_LENGTH = 160;

/** The quote on one line: the input makes a paragraph of every line it is given. */
const quoteLine = (quote: string) => {
  const characters = [...quote.replaceAll(/\s+/g, ' ').trim()];
  if (characters.length <= QUOTE_MAX_LENGTH) return characters.join('');
  const half = Math.floor(QUOTE_MAX_LENGTH / 2);
  return `${characters.slice(0, half).join('')}…${characters.slice(-half).join('')}`;
};

interface AnnotatedDocument {
  /** Set for a document of the conversation's agent, which reads it from its reference chip. */
  agentDocumentId?: string;
  title: string;
  url?: string;
}

/** The document as the agent can open it: a reference, or a link when it is not the agent's. */
const documentReference = ({ agentDocumentId, title, url }: AnnotatedDocument) => {
  if (agentDocumentId) return formatReferDocumentTag(agentDocumentId, title);
  const name = title.replaceAll(/[[\]]/g, '');
  return url ? `[${name}](${url})` : name;
};

/**
 * What goes into the input: the document, then one numbered line per annotation in reading order.
 */
export const buildAnnotationMessage = (
  annotations: DocumentAnnotation[],
  { t, ...document }: AnnotatedDocument & { t: TFunction<'chat'> },
) => {
  const header = t('agentDocument.annotation.message.header', {
    count: annotations.length,
    document: documentReference(document),
  });
  const items = annotations
    .toSorted((a, b) => a.anchor.start - b.anchor.start)
    .map(({ anchor, note }, index) =>
      t('agentDocument.annotation.message.item', {
        index: index + 1,
        note,
        quote: quoteLine(anchor.quote),
      }),
    );
  return [header, ...items].join('\n');
};
