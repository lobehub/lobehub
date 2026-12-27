/**
 * Per-operation analysis: what one agent turn was about (classification, written when the
 * operation settles) and how the user received it (feedback, written when the user's next
 * message arrives). Both land on the same `operation_analyses` row.
 */

/**
 * Satisfaction the user's next message expressed about this turn. From prompt version `v3` on it is
 * derived from the reaction and the emotion, never asked of the model.
 *
 * - `neutral`: the user moved the work forward, or only corrected its format, which is low urgency
 *   and reported on its own.
 * - `unstated`: the user only asked something, so there is no opinion to read. Stays in the total of
 *   a dissatisfaction rate, never in its numerator.
 */
export const OPERATION_FEEDBACK_RESULTS = [
  'satisfied',
  'neutral',
  'unstated',
  'not_satisfied',
] as const;

export type OperationFeedbackResult = (typeof OPERATION_FEEDBACK_RESULTS)[number];

/**
 * What the user's next message did about this turn. Kept as fine as people label it, so a coarser
 * grouping can change without judging again.
 */
export const OPERATION_FEEDBACK_REACTIONS = [
  'approve',
  'proceed',
  'instruct',
  'choose',
  'provide',
  'set_rule',
  'follow_up',
  'correct',
  'give_up',
  'not_user',
  'other',
] as const;

export type OperationFeedbackReaction = (typeof OPERATION_FEEDBACK_REACTIONS)[number];

/** Whether a correction or requirement is about the substance or only its presentation. */
export const OPERATION_FEEDBACK_ASPECTS = ['content', 'format'] as const;

export type OperationFeedbackAspect = (typeof OPERATION_FEEDBACK_ASPECTS)[number];

/** Tone of the user's own words, judged apart from what they did. */
export const OPERATION_FEEDBACK_EMOTIONS = ['positive', 'calm', 'frustrated'] as const;

export type OperationFeedbackEmotion = (typeof OPERATION_FEEDBACK_EMOTIONS)[number];

/**
 * What the judge reads from the user's message, one key per dimension. Every dimension holds a list
 * with the main value first, so a new dimension or a second value needs no schema change. A
 * dimension that does not apply is left out. `OperationFeedbackResult` follows from these.
 */
export interface OperationFeedbackLabels {
  [dimension: string]: string[] | undefined;
  /** Only with a correction, a requirement or a standing rule. */
  aspect?: OperationFeedbackAspect[];
  emotion?: OperationFeedbackEmotion[];
  /** The main thing the message did, then whatever else it clearly did. */
  reaction: OperationFeedbackReaction[];
}

/**
 * `operation_analyses.labels`: the dimensions of each writer under its own key, so a new judgement
 * replaces its own labels and leaves the other half alone.
 */
export interface OperationAnalysisLabels {
  classification?: Record<string, unknown>;
  feedback?: OperationFeedbackLabels;
}

/**
 * Platform failure in the judged turn, decided from recorded errors rather than by the model.
 * Absent (`null`) when the turn had none.
 */
export type OperationFeedbackFault = 'provider' | 'tool';

/** One quoted cue the feedback judgement rests on. */
export interface OperationFeedbackEvidence {
  cue: string;
  excerpt: string;
}

/** The user's reception of one turn, judged from the message that followed it. */
export interface OperationFeedback {
  confidence: number;
  evidence: OperationFeedbackEvidence[];
  fault: OperationFeedbackFault | null;
  /** Prompt version of the judge that produced it. */
  feedbackVersion: string;
  labels: OperationFeedbackLabels;
  reason: string;
  /** `null` when the message was not the user's own words, so nothing was judged. */
  result: OperationFeedbackResult | null;
  /** The assistant message that was judged. */
  targetMessageId: string;
  /** The user message whose arrival triggered the judgement. */
  triggerMessageId: string;
}

/**
 * Classification of one operation. Shares the topic analysis vocabulary so the two levels stay
 * comparable; `taxonomyVersion` fixes which vocabulary the values come from.
 */
export interface OperationClassificationResult {
  category: string;
  intent?: string | null;
  /** Additional classification dimensions that do not need their own column. */
  labels?: Record<string, unknown>;
  /** How the classification was produced (prompt version, inputs), not what it concluded. */
  metadata?: Record<string, unknown>;
  model: string;
  provider: string;
  secondaryCategory?: string | null;
  taxonomyVersion: string;
}

/** Who checked an operation analysis: a person, or an LLM judge run automatically. */
export const OPERATION_ANALYSIS_REVIEW_SOURCES = ['human', 'judge'] as const;

export type OperationAnalysisReviewSource = (typeof OPERATION_ANALYSIS_REVIEW_SOURCES)[number];

/**
 * - `correct`: the analysis holds; `expected` is empty.
 * - `corrected`: at least one expected value differs from the analysis.
 * - `unsure`: the transcript does not settle it; expected values are optional guesses.
 */
export const OPERATION_ANALYSIS_REVIEW_VERDICTS = ['correct', 'corrected', 'unsure'] as const;

export type OperationAnalysisReviewVerdict = (typeof OPERATION_ANALYSIS_REVIEW_VERDICTS)[number];

/** The values a reviewer expected. An absent field agrees with the analysis. */
export interface OperationAnalysisReviewExpected {
  category?: string;
  fault?: OperationFeedbackFault | null;
  intent?: string;
  result?: OperationFeedbackResult;
  secondaryCategory?: string;
}

/**
 * The analysis as it stood when the review was written, so the comparison survives a later
 * re-analysis that overwrites the row.
 */
export interface OperationAnalysisReviewSnapshot {
  /** When the reviewed analysis was last written, ISO 8601. */
  analyzedAt: string;
  category: string | null;
  fault: OperationFeedbackFault | null;
  feedbackVersion: string | null;
  intent: string | null;
  result: OperationFeedbackResult | null;
  secondaryCategory: string | null;
  taxonomyVersion: string | null;
}

/** One calibration check of an operation analysis. */
export interface OperationAnalysisReview {
  expected: OperationAnalysisReviewExpected;
  modelSnapshot: OperationAnalysisReviewSnapshot;
  note?: string;
  /** ISO 8601. */
  reviewedAt: string;
  /** Who reviewed: a user id for a person, a model id for a judge. */
  reviewer?: string;
  verdict: OperationAnalysisReviewVerdict;
}

/** At most one review per source on an analysis. */
export interface OperationAnalysisReviews {
  human?: OperationAnalysisReview;
  judge?: OperationAnalysisReview;
}
