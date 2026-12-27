/**
 * Classification of one topic, produced after its auto summary is written.
 * The label vocabularies are versioned by `taxonomyVersion`; this contract only
 * fixes the shape, not the label values.
 */
export interface TopicAnalysisResult {
  /** Primary task category id. */
  category: string;
  /** What the user wanted back, e.g. information vs. a produced result. */
  intent?: string | null;
  /** Additional classification dimensions that do not need their own column. */
  labels?: Record<string, unknown>;
  /** How the analysis was produced (prompt version, inputs, timings), not what it concluded. */
  metadata?: Record<string, unknown>;
  model: string;
  /** Whether the user's goal was reached. */
  outcome?: string | null;
  provider: string;
  secondaryCategory?: string | null;
  taxonomyVersion: string;
}

/** Who checked a topic analysis: a person, or an LLM judge run automatically. */
export const TOPIC_ANALYSIS_REVIEW_SOURCES = ['human', 'judge'] as const;

export type TopicAnalysisReviewSource = (typeof TOPIC_ANALYSIS_REVIEW_SOURCES)[number];

/**
 * - `correct`: the model's classification holds; `expected` is empty.
 * - `corrected`: at least one expected value differs from the model's.
 * - `unsure`: the transcript does not settle it; expected values are optional guesses.
 */
export const TOPIC_ANALYSIS_REVIEW_VERDICTS = ['correct', 'corrected', 'unsure'] as const;

export type TopicAnalysisReviewVerdict = (typeof TOPIC_ANALYSIS_REVIEW_VERDICTS)[number];

/** The values a reviewer expected. An absent field agrees with the model. */
export interface TopicAnalysisReviewExpected {
  category?: string;
  collaborationMode?: string;
  intent?: string;
  outcome?: string;
  secondaryCategory?: string;
}

/**
 * The model's classification as it stood when the review was written, so the
 * comparison survives a later re-analysis that replaces the analysis.
 */
export interface TopicAnalysisReviewModelSnapshot {
  /** When the reviewed analysis was written, ISO 8601. */
  analyzedAt: string;
  category: string;
  collaborationMode: string | null;
  intent: string | null;
  model: string | null;
  outcome: string | null;
  promptVersion: string | null;
  secondaryCategory: string | null;
}

/** One calibration check of a topic analysis. */
export interface TopicAnalysisReview {
  expected: TopicAnalysisReviewExpected;
  modelSnapshot: TopicAnalysisReviewModelSnapshot;
  note?: string;
  /** ISO 8601. */
  reviewedAt: string;
  /** Who reviewed: a user id for a person, a model id for a judge. */
  reviewer?: string;
  verdict: TopicAnalysisReviewVerdict;
}

/** At most one review per source on an analysis. */
export interface TopicAnalysisReviews {
  human?: TopicAnalysisReview;
  judge?: TopicAnalysisReview;
}
