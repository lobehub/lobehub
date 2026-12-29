import {
  $createParagraphNode,
  $createTextNode,
  $getRoot,
  type LexicalEditor,
  type LexicalNode,
} from 'lexical';

import {
  $createReferDocumentNode,
  REFER_DOCUMENT_TAG,
} from '@/features/ChatInput/InputEditor/ReferDocument';

const REFERENCE = new RegExp(`<${REFER_DOCUMENT_TAG} name="([^"]*)" id="([^"]*)" />`, 'g');

/** A document reference in the text shows as its chip, not as the raw tag. */
const $lineNodes = (line: string): LexicalNode[] => {
  const nodes: LexicalNode[] = [];
  let end = 0;
  for (const match of line.matchAll(REFERENCE)) {
    if (match.index > end) nodes.push($createTextNode(line.slice(end, match.index)));
    nodes.push($createReferDocumentNode(match[2], match[1]));
    end = match.index + match[0].length;
  }
  if (end < line.length) nodes.push($createTextNode(line.slice(end)));
  return nodes;
};

/** Adds text after what the person already typed, one paragraph per line and a blank one between. */
export const appendToInput = (editor: LexicalEditor, text: string) =>
  editor.update(() => {
    const root = $getRoot();
    const paragraphs = text
      .split('\n')
      .map((line) => $createParagraphNode().append(...$lineNodes(line)));
    // An empty input still holds one blank paragraph; the text replaces it.
    if (root.getTextContent().trim()) root.append($createParagraphNode());
    else root.clear();
    root.append(...paragraphs);
    paragraphs.at(-1)?.selectEnd();
  });
