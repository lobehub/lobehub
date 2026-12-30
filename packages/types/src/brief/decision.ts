/**
 * What a decision brief carries besides its question (`title`) and background
 * (`summary`): the Agent's own advice, the evidence it rests on, and the draft of
 * any outward action approving it would take (a PR comment, a reply to a customer).
 * Evidence is not only code: a quoted message, a figure, a task or a document
 * count as much as a PR. Lives in
 * `metadata.decision`, so the inbox can lay it out instead of reading it from prose.
 */
export interface BriefDecisionRefStat {
  label: string;
  /** `ok` reads green (CI passed), `warn` amber (waiting), `danger` red (failing). */
  tone?: 'danger' | 'ok' | 'warn';
}

/**
 * What a piece of evidence is, which picks its icon: a `message` someone sent
 * (feedback, an email, a remark in a channel), a `data` point (a metric, an
 * order, a bill), a `task`, a `document` or `file`, a plain `link`, or a
 * code `pr` / `issue`.
 */
export type BriefDecisionRefType =
  'data' | 'document' | 'file' | 'issue' | 'link' | 'message' | 'pr' | 'task';

/** One row of evidence the decision rests on. */
export interface BriefDecisionRef {
  /** The words themselves when they are the evidence, e.g. what a customer wrote. */
  quote?: string;
  /** Short tags under the row, e.g. "CI 12/12", "¥12k / yr", "+18% WoW". */
  stats?: BriefDecisionRefStat[];
  /** Second line, e.g. "#24765 · all green" or "Customer A · last Friday". */
  subtitle?: string;
  title: string;
  type?: BriefDecisionRefType;
  /**
   * Opened on click: an http(s) link, or a path inside the app (`/task/T-12`)
   * for a document, task or conversation in LobeHub.
   */
  url?: string;
}

export interface BriefDecisionDraft {
  /** What the draft is, e.g. "PR comment"; defaults to a generic "Draft". */
  label?: string;
  text: string;
}

/**
 * One line of what the person weighs, e.g. "If not: the bug stays open", "Risk: 9 files change".
 * On an action, one step of what follows once it is picked.
 */
export interface BriefDecisionPoint {
  /** What the line is about, in a word or two: "Risk", "If not", "First". */
  label: string;
  /** A quieter line under `text`. */
  note?: string;
  text: string;
}

export interface BriefDecisionMetadata {
  /** Text of an outward action the approval sends as is, shown for the person to read first. */
  draft?: BriefDecisionDraft;
  /** What happens if the answer is no, the risk and the like, one line each. */
  points?: BriefDecisionPoint[];
  /** The action key the Agent advises, set apart among the brief's buttons. */
  recommendedAction?: string;
  refs?: BriefDecisionRef[];
  /** The Agent's advice in one or two sentences, e.g. "Approve; I'll watch canary for an hour." */
  suggestion?: string;
}

export const BRIEF_DECISION_LIMITS = {
  draftLength: 4000,
  labelLength: 80,
  maxPoints: 5,
  maxRefs: 10,
  maxStats: 6,
  pointLabelLength: 24,
  pointNoteLength: 200,
  pointTextLength: 200,
  quoteLength: 1000,
  subtitleLength: 200,
  suggestionLength: 1000,
  titleLength: 200,
  urlLength: 2048,
} as const;

const REF_TYPES = new Set<string>([
  'data',
  'document',
  'file',
  'issue',
  'link',
  'message',
  'pr',
  'task',
] satisfies BriefDecisionRefType[]);
/** Older or looser names an Agent may still send. */
const REF_TYPE_ALIASES: Record<string, BriefDecisionRefType> = { url: 'link' };

const refType = (value: unknown): BriefDecisionRefType | undefined => {
  if (typeof value !== 'string') return undefined;
  const type = REF_TYPE_ALIASES[value] ?? value;
  return REF_TYPES.has(type) ? (type as BriefDecisionRefType) : undefined;
};
const TONES = new Set(['danger', 'ok', 'warn']);

const text = (value: unknown, max: number): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, max) : undefined;
};

const APP_PATH_BASE = 'https://app.invalid';

/**
 * An http(s) link, or a root-relative path inside the app. A path that the URL
 * parser would turn into another host (`//evil.com`, `/\evil.com`) is dropped.
 */
const refUrl = (value: unknown): string | undefined => {
  const raw = text(value, BRIEF_DECISION_LIMITS.urlLength);
  if (!raw) return undefined;
  try {
    if (raw.startsWith('/')) {
      return new URL(raw, APP_PATH_BASE).origin === APP_PATH_BASE ? raw : undefined;
    }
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
  const quote = text(raw.quote, BRIEF_DECISION_LIMITS.quoteLength);
  const subtitle = text(raw.subtitle, BRIEF_DECISION_LIMITS.subtitleLength);
  const type = refType(raw.type);
  const url = refUrl(raw.url);
  return {
    title,
    ...(quote && { quote }),
    ...(stats.length > 0 && { stats }),
    ...(subtitle && { subtitle }),
    ...(type && { type }),
    ...(url && { url }),
  };
};

const normalizePoints = (value: unknown): BriefDecisionPoint[] =>
  (Array.isArray(value) ? value : [])
    .flatMap((point): BriefDecisionPoint[] => {
      const raw = record(point);
      const label = text(raw?.label, BRIEF_DECISION_LIMITS.pointLabelLength);
      const body = text(raw?.text, BRIEF_DECISION_LIMITS.pointTextLength);
      if (!label || !body) return [];
      const note = text(raw?.note, BRIEF_DECISION_LIMITS.pointNoteLength);
      return [{ label, text: body, ...(note && { note }) }];
    })
    .slice(0, BRIEF_DECISION_LIMITS.maxPoints);

/**
 * Cleans what an action says about itself (`note`, `points`) the way
 * `normalizeBriefDecisionMetadata` cleans the brief's own; the rest of the action is left as is.
 */
export const normalizeBriefActions = <T extends object>(actions: readonly T[]): T[] =>
  actions.map((action) => {
    const { note: rawNote, points: rawPoints, ...rest } = record(action) ?? {};
    const note = text(rawNote, BRIEF_DECISION_LIMITS.pointNoteLength);
    const points = normalizePoints(rawPoints);
    return { ...rest, ...(note && { note }), ...(points.length > 0 && { points }) } as T;
  });

/**
 * Keeps what an Agent sent for `metadata.decision` that the inbox can safely show:
 * trimmed, capped text, http(s) links or in-app paths only, and nothing at all when every field is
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
  const points = normalizePoints(raw.points);
  const draftRaw = record(raw.draft);
  const draftText = text(draftRaw?.text, BRIEF_DECISION_LIMITS.draftLength);
  const draftLabel = text(draftRaw?.label, BRIEF_DECISION_LIMITS.labelLength);
  const draft = draftText
    ? { text: draftText, ...(draftLabel && { label: draftLabel }) }
    : undefined;

  const decision: BriefDecisionMetadata = {
    ...(draft && { draft }),
    ...(points.length > 0 && { points }),
    ...(recommendedAction && { recommendedAction }),
    ...(refs.length > 0 && { refs }),
    ...(suggestion && { suggestion }),
  };
  return Object.keys(decision).length > 0 ? decision : undefined;
};
