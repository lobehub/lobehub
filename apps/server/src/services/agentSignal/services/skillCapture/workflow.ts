/**
 * Pure rules for "this agent keeps running the same tool workflow".
 *
 * A topic's workflow is the set of distinct tools (`identifier/apiName`) it called. Two topics
 * run the same workflow when those sets mostly overlap. The thresholds are kept here, apart
 * from the queries, so they can be tested and tuned without a database.
 */

/** Topics (the current one included) that must share the workflow before it is offered. */
export const SKILL_CAPTURE_MIN_TOPICS = 3;
/** Distinct tools a workflow needs; one tool used often is a habit, not a procedure. */
export const SKILL_CAPTURE_MIN_DISTINCT_TOOLS = 2;
/** Tool calls the current topic needs before its workflow counts. */
export const SKILL_CAPTURE_MIN_TOOL_CALLS = 3;
/** Jaccard overlap above which two topics run the same workflow. */
export const SKILL_CAPTURE_MIN_SIMILARITY = 0.6;
/** How far back other topics are compared. */
export const SKILL_CAPTURE_LOOKBACK_DAYS = 30;
/** Recent topics compared, newest first. */
export const SKILL_CAPTURE_MAX_CANDIDATE_TOPICS = 60;

/**
 * Tools that run in the background of every conversation and say nothing about the workflow
 * the user is doing (self-iteration recorders). Matched by identifier prefix.
 */
const IGNORED_TOOL_PREFIXES = ['agent-signal', 'lobe-self-feedback-intent'];

export const isWorkflowTool = (identifier: string | null | undefined) =>
  Boolean(identifier) && !IGNORED_TOOL_PREFIXES.some((prefix) => identifier!.startsWith(prefix));

export const toToolKey = (
  identifier: string | null | undefined,
  apiName: string | null | undefined,
) => [identifier, apiName].filter(Boolean).join('/');

export interface TopicWorkflow {
  /** Tool calls in the topic, workflow tools only. */
  calls: number;
  /** Distinct workflow tool keys. */
  toolKeys: string[];
  topicId: string;
}

/** Jaccard similarity of two tool-key sets. */
export const workflowSimilarity = (a: readonly string[], b: readonly string[]) => {
  if (a.length === 0 || b.length === 0) return 0;
  const left = new Set(a);
  const right = new Set(b);
  let shared = 0;
  for (const key of left) if (right.has(key)) shared += 1;

  return shared / (left.size + right.size - shared);
};

/** Whether a topic's own workflow is substantial enough to offer as a skill. */
export const isCapturableWorkflow = (workflow: TopicWorkflow) =>
  workflow.toolKeys.length >= SKILL_CAPTURE_MIN_DISTINCT_TOOLS &&
  workflow.calls >= SKILL_CAPTURE_MIN_TOOL_CALLS;

/**
 * Finds the other topics that ran the current topic's workflow.
 *
 * Returns:
 * - Matching topics, most similar first; ties keep the candidates' (newest-first) order
 */
export const findMatchingWorkflows = (current: TopicWorkflow, candidates: TopicWorkflow[]) =>
  candidates
    .filter((candidate) => candidate.topicId !== current.topicId)
    .map((candidate, index) => ({
      candidate,
      index,
      similarity: workflowSimilarity(current.toolKeys, candidate.toolKeys),
    }))
    .filter(({ candidate, similarity }) => {
      if (similarity < SKILL_CAPTURE_MIN_SIMILARITY) return false;
      const shared = candidate.toolKeys.filter((key) => current.toolKeys.includes(key));

      return shared.length >= SKILL_CAPTURE_MIN_DISTINCT_TOOLS;
    })
    .sort((a, b) => b.similarity - a.similarity || a.index - b.index)
    .map(({ candidate }) => candidate);
