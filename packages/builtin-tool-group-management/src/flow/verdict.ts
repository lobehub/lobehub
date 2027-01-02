import type { FlowMemberResult, FlowVerdict } from './types';

const VERDICT_TAG = /<verdict>\s*(pass|fail)\s*<\/verdict>/gi;
/** Models now and then write the word without the tag; accept it only on the last line. */
const VERDICT_LAST_LINE = /^\W*verdict\W+(pass|fail)(?:ed)?\W*$/i;
/**
 * Without the marker, an answer that opens with the bare verdict is still
 * clear. Anything less direct is not, and the user is asked.
 */
const VERDICT_OPENING =
  /^[\s*_#>]*(?:(不通过|未通过|没通过|没有通过|not pass(?:ed)?|does not pass|fail(?:ed|s)?)|(?:审核|审稿|检查)?通过|pass(?:ed|es)?)[\s*_]*(?:[。.,，;；:：!！\n]|$)/i;

export const parseVerdict = (content: string): FlowVerdict => {
  const tags = [...content.matchAll(VERDICT_TAG)];
  if (tags.length > 0) return tags.at(-1)![1].toLowerCase() as FlowVerdict;

  const lastLine = content.trim().split('\n').at(-1) ?? '';
  const match = lastLine.match(VERDICT_LAST_LINE);
  if (match) return match[1].toLowerCase() as FlowVerdict;

  const opening = content.match(VERDICT_OPENING);
  if (!opening) return 'unknown';
  return opening[1] ? 'fail' : 'pass';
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
