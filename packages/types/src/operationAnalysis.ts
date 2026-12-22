/**
 * Per-operation analysis: what one agent turn was about (classification, written when the
 * operation settles) and how the user received it (feedback, written when the user's next
 * message arrives). Both land on the same `operation_analyses` row.
 */

/** Satisfaction the user's next message expressed about this turn. */
export const OPERATION_FEEDBACK_RESULTS = ['satisfied', 'neutral', 'not_satisfied'] as const;

export type OperationFeedbackResult = (typeof OPERATION_FEEDBACK_RESULTS)[number];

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
  reason: string;
  result: OperationFeedbackResult;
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
