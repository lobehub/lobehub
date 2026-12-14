/**
 * What a decision brief carries besides its question (`title`) and background
 * (`summary`): the Agent's own advice, the evidence it rests on, and the draft of
 * any outward action approving it would take (a PR comment, a reply). Lives in
 * `metadata.decision`, so the inbox can lay it out instead of reading it from prose.
 */
export interface BriefDecisionRefStat {
  label: string;
  /** `ok` reads green (CI passed), `warn` amber (waiting), `danger` red (failing). */
  tone?: 'danger' | 'ok' | 'warn';
}

/** One row of evidence: a PR, an issue, a page or a document the decision rests on. */
export interface BriefDecisionRef {
  /** Short counters under the row, e.g. "CI 12/12", "0 reviews", "+412 −96". */
  stats?: BriefDecisionRefStat[];
  /** Second line, e.g. "#24765 · all green · waiting for review". */
  subtitle?: string;
  title: string;
  type?: 'document' | 'file' | 'issue' | 'pr' | 'url';
  /** Opened on click; only http(s) links are kept. */
  url?: string;
}

export interface BriefDecisionDraft {
  /** What the draft is, e.g. "PR comment"; defaults to a generic "Draft". */
  label?: string;
  text: string;
}

export interface BriefDecisionMetadata {
  /** Text of an outward action the approval sends as is, shown for the person to read first. */
  draft?: BriefDecisionDraft;
  /** The action key the Agent advises, set apart among the brief's buttons. */
  recommendedAction?: string;
  refs?: BriefDecisionRef[];
  /** The Agent's advice in one or two sentences, e.g. "Approve; I'll watch canary for an hour." */
  suggestion?: string;
}

export const BRIEF_DECISION_LIMITS = {
  draftLength: 4000,
  labelLength: 80,
  maxRefs: 10,
  maxStats: 6,
  subtitleLength: 200,
  suggestionLength: 1000,
  titleLength: 200,
  urlLength: 2048,
} as const;

const REF_TYPES = new Set(['document', 'file', 'issue', 'pr', 'url']);
const TONES = new Set(['danger', 'ok', 'warn']);

const text = (value: unknown, max: number): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, max) : undefined;
};

const httpUrl = (value: unknown): string | undefined => {
  const raw = text(value, BRIEF_DECISION_LIMITS.urlLength);
  if (!raw) return undefined;
  try {
    const { protocol } = new URL(raw);
    return protocol === 'http:' || protocol === 'https:' ? raw : undefined;
  } catch {
    return undefined;
  }
};

const record = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

const normalizeRef = (value: unknown): BriefDecisionRef | undefined => {
  const raw = record(value);
  const title = text(raw?.title, BRIEF_DECISION_LIMITS.titleLength);
  if (!raw || !title) return undefined;
  const stats = (Array.isArray(raw.stats) ? raw.stats : [])
    .flatMap((stat): BriefDecisionRefStat[] => {
      const s = record(stat);
      const label = text(s?.label, BRIEF_DECISION_LIMITS.labelLength);
      if (!label) return [];
      return [{ label, ...(TONES.has(s?.tone as string) && { tone: s!.tone as never }) }];
    })
    .slice(0, BRIEF_DECISION_LIMITS.maxStats);
  const subtitle = text(raw.subtitle, BRIEF_DECISION_LIMITS.subtitleLength);
  const url = httpUrl(raw.url);
  return {
    title,
    ...(stats.length > 0 && { stats }),
    ...(subtitle && { subtitle }),
    ...(REF_TYPES.has(raw.type as string) && { type: raw.type as BriefDecisionRef['type'] }),
    ...(url && { url }),
  };
};

/**
 * Keeps what an Agent sent for `metadata.decision` that the inbox can safely show:
 * trimmed, capped text, http(s) links only, and nothing at all when every field is
 * empty. `actionKeys` drops a `recommendedAction` that names no button of the brief.
 */
export const normalizeBriefDecisionMetadata = (
  input: unknown,
  actionKeys?: readonly string[],
): BriefDecisionMetadata | undefined => {
  const raw = record(input);
  if (!raw) return undefined;

  const suggestion = text(raw.suggestion, BRIEF_DECISION_LIMITS.suggestionLength);
  const recommended = text(raw.recommendedAction, BRIEF_DECISION_LIMITS.labelLength);
  const recommendedAction =
    recommended && (!actionKeys || actionKeys.includes(recommended)) ? recommended : undefined;
  const refs = (Array.isArray(raw.refs) ? raw.refs : [])
    .map(normalizeRef)
    .filter((ref): ref is BriefDecisionRef => !!ref)
    .slice(0, BRIEF_DECISION_LIMITS.maxRefs);
  const draftRaw = record(raw.draft);
  const draftText = text(draftRaw?.text, BRIEF_DECISION_LIMITS.draftLength);
  const draftLabel = text(draftRaw?.label, BRIEF_DECISION_LIMITS.labelLength);
  const draft = draftText
    ? { text: draftText, ...(draftLabel && { label: draftLabel }) }
    : undefined;

  const decision: BriefDecisionMetadata = {
    ...(draft && { draft }),
    ...(recommendedAction && { recommendedAction }),
    ...(refs.length > 0 && { refs }),
    ...(suggestion && { suggestion }),
  };
  return Object.keys(decision).length > 0 ? decision : undefined;
};
