import { shapeProseForWorkflowHeadline } from '@/features/Conversation/Messages/AssistantGroup/toolDisplayNames';

const SENTENCE_END = /[。！？!?]|\.(?=\s|$)/;

const splitFinishedSentences = (paragraph: string): { finished: string[]; rest: string } => {
  const finished: string[] = [];
  let rest = paragraph;
  let match = SENTENCE_END.exec(rest);
  while (match) {
    const end = match.index + match[0].length;
    const sentence = rest.slice(0, end).trim();
    if (sentence) finished.push(sentence);
    rest = rest.slice(end);
    match = SENTENCE_END.exec(rest);
  }
  return { finished, rest: rest.trim() };
};

// The paragraph still streaming only contributes its finished sentences, so the line
// never shows half a sentence that is about to change.
export const getLatestReasoningLine = (content: string): string => {
  const paragraphs = content.replaceAll('\r\n', '\n').split(/\n\s*\n/);

  for (let i = paragraphs.length - 1; i >= 0; i--) {
    const paragraph = paragraphs[i].trim();
    if (!paragraph) continue;

    const isStreaming = i === paragraphs.length - 1;
    const { finished, rest } = splitFinishedSentences(paragraph);
    const candidate = !isStreaming && rest ? rest : finished.at(-1);
    if (candidate) return shapeProseForWorkflowHeadline(candidate);
  }

  return '';
};
