import { normalizeBuiltinToolIdentifier } from '@lobechat/types';

/**
 * Pure rules for "this agent keeps doing the same job".
 *
 * A topic's workflow is the set of distinct tools (`identifier/apiName`) it called. Tools only
 * narrow the field: agents do unrelated work with the same few general tools, so whether two
 * topics did the same job is decided from what was asked (see `judgeSameJobs`). The thresholds
 * are kept here, apart from the queries, so they can be tested and tuned without a database.
 */

/** Topics (the current one included) that must share the workflow before it is offered. */
export const SKILL_CAPTURE_MIN_TOPICS = 3;
/**
 * Distinct tools a workflow needs; one tool used often is a habit, not a procedure. A command
 * runner is the exception: one `runCommand` stands for any number of steps.
 */
export const SKILL_CAPTURE_MIN_DISTINCT_TOOLS = 2;
/** Tool calls the current topic needs before its workflow counts. */
export const SKILL_CAPTURE_MIN_TOOL_CALLS = 3;
/**
 * Jaccard overlap above which two topics count as the same workflow on tools alone: the rule
 * used when no decision model is available to read what was asked.
 */
export const SKILL_CAPTURE_MIN_SIMILARITY = 0.6;
/** How far back other topics are compared. */
export const SKILL_CAPTURE_LOOKBACK_DAYS = 30;
/** Recent topics compared, newest first. */
export const SKILL_CAPTURE_MAX_CANDIDATE_TOPICS = 60;
/** Candidates handed to the same-job judge in one call, the closest by tools first. */
export const SKILL_CAPTURE_MAX_JUDGED_TOPICS = 12;

/**
 * Tools that run in the background of every conversation and say nothing about the workflow
 * the user is doing (self-iteration recorders). Matched by identifier prefix.
 */
const IGNORED_TOOL_PREFIXES = ['agent-signal', 'builtin-self-feedback-intent', 'lobe-activator'];
/** Finding, loading and editing skills: how a run gets ready, whatever the job is. */
const IGNORED_API_NAMES = new Set([
  'activateSkill',
  'createSkill',
  'getSkill',
  'listSkills',
  'readReference',
  'updateSkill',
]);
/** One of these tools can carry a whole procedure. */
const COMMAND_API_NAMES = new Set(['execScript', 'executeCode', 'runCommand']);

export const isWorkflowTool = (
  identifier: string | null | undefined,
  apiName?: string | null | undefined,
) =>
  Boolean(identifier) &&
  !IGNORED_TOOL_PREFIXES.some((prefix) =>
    normalizeBuiltinToolIdentifier(identifier!).startsWith(prefix),
  ) &&
  !(apiName && IGNORED_API_NAMES.has(apiName));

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
  workflow.calls >= SKILL_CAPTURE_MIN_TOOL_CALLS &&
  (workflow.toolKeys.length >= SKILL_CAPTURE_MIN_DISTINCT_TOOLS ||
    workflow.toolKeys.some((key) => COMMAND_API_NAMES.has(key.split('/').at(-1)!)));

/**
 * Picks the topics worth asking the same-job judge about: any that share a tool with the current
 * one, most similar first; ties keep the candidates' (newest-first) order. Deliberately loose,
 * since the same job is often done with a slightly different set of tools.
 */
export const pickJudgeCandidates = (
  current: TopicWorkflow,
  candidates: TopicWorkflow[],
  /** Topics whose workflow was already saved or dismissed: always asked about, so none is missed. */
  handled: ReadonlySet<string> = new Set(),
) =>
  candidates
    .filter((candidate) => candidate.topicId !== current.topicId)
    .map((candidate, index) => ({
      candidate,
      index,
      similarity: workflowSimilarity(current.toolKeys, candidate.toolKeys),
    }))
    .filter(({ similarity }) => similarity > 0)
    .sort(
      (a, b) =>
        Number(handled.has(b.candidate.topicId)) - Number(handled.has(a.candidate.topicId)) ||
        b.similarity - a.similarity ||
        a.index - b.index,
    )
    .slice(0, SKILL_CAPTURE_MAX_JUDGED_TOPICS)
    .map(({ candidate }) => candidate);

/**
 * Finds the other topics that ran the current topic's workflow, judged on tools alone.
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
