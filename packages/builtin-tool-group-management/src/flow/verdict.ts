import type { FlowMemberResult, FlowVerdict } from './types';

const VERDICT_TAG = /<verdict>\s*(pass|fail)\s*<\/verdict>/gi;
/** Models now and then write the word without the tag; accept it only on the last line. */
const VERDICT_LAST_LINE = /^\W*verdict\W+(pass|fail)(?:ed)?\W*$/i;

export const parseVerdict = (content: string): FlowVerdict => {
  const tags = [...content.matchAll(VERDICT_TAG)];
  if (tags.length > 0) return tags.at(-1)![1].toLowerCase() as FlowVerdict;

  const lastLine = content.trim().split('\n').at(-1) ?? '';
  const match = lastLine.match(VERDICT_LAST_LINE);
  return match ? (match[1].toLowerCase() as FlowVerdict) : 'unknown';
};

/** One "not passed" sends the work back; every member has to agree for it to pass. */
export const mergeVerdicts = (members: Pick<FlowMemberResult, 'content'>[]): FlowVerdict => {
  const verdicts = members.map((member) => parseVerdict(member.content));
  if (verdicts.includes('fail')) return 'fail';
  if (verdicts.length > 0 && verdicts.every((verdict) => verdict === 'pass')) return 'pass';
  return 'unknown';
};

/** The result as people read it, without the line meant for the program. */
export const stripVerdict = (content: string): string => {
  const withoutTags = content.replaceAll(VERDICT_TAG, '').trimEnd();
  const lines = withoutTags.split('\n');
  if (VERDICT_LAST_LINE.test(lines.at(-1) ?? '')) lines.pop();
  return lines.join('\n').trimEnd();
};
