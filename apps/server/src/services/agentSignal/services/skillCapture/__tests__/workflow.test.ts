// @vitest-environment node
import { describe, expect, it } from 'vitest';

import {
  findMatchingWorkflows,
  isCapturableWorkflow,
  isWorkflowTool,
  pickJudgeCandidates,
  SKILL_CAPTURE_MAX_JUDGED_TOPICS,
  toToolKey,
  workflowSimilarity,
} from '../workflow';

const flow = (topicId: string, toolKeys: string[], calls = 6) => ({ calls, toolKeys, topicId });

describe('skill capture workflow rules', () => {
  it('measures workflow overlap as Jaccard similarity of tool sets', () => {
    expect(workflowSimilarity(['a/x', 'b/y'], ['a/x', 'b/y'])).toBe(1);
    expect(workflowSimilarity(['a/x', 'b/y', 'c/z'], ['a/x', 'b/y'])).toBeCloseTo(2 / 3);
    expect(workflowSimilarity(['a/x'], ['b/y'])).toBe(0);
    expect(workflowSimilarity([], ['a/x'])).toBe(0);
  });

  /**
   * One tool used often is a habit, not a procedure; a handful of calls is not a run yet.
   */
  it('only offers workflows with two or more tools and three or more calls', () => {
    expect(isCapturableWorkflow(flow('t1', ['a/x', 'b/y'], 3))).toBe(true);
    expect(isCapturableWorkflow(flow('t1', ['a/x'], 50))).toBe(false);
    expect(isCapturableWorkflow(flow('t1', ['a/x', 'b/y'], 2))).toBe(false);
  });

  it('accepts a command runner on its own: one tool that carries any number of steps', () => {
    expect(isCapturableWorkflow(flow('t1', ['builtin-skills/runCommand'], 5))).toBe(true);
    expect(isCapturableWorkflow(flow('t1', ['builtin-skills/runCommand'], 2))).toBe(false);
  });

  it('ignores loading and editing skills, which every kind of work starts with', () => {
    expect(isWorkflowTool('builtin-skills', 'activateSkill')).toBe(false);
    expect(isWorkflowTool('builtin-skills', 'createSkill')).toBe(false);
    expect(isWorkflowTool('lobe-activator', 'activateTools')).toBe(false);
    expect(isWorkflowTool('builtin-skills', 'execScript')).toBe(true);
  });

  it('asks the judge about any topic sharing a tool, handled ones first, up to the cap', () => {
    const current = flow('now', ['a/x', 'b/y']);
    const many = Array.from({ length: 20 }, (_, index) => flow(`t${index}`, ['a/x', 'b/y']));
    const picked = pickJudgeCandidates(
      current,
      [current, flow('none', ['c/z']), ...many, flow('saved', ['a/x', 'c/z', 'd/w'])],
      new Set(['saved']),
    );

    expect(picked).toHaveLength(SKILL_CAPTURE_MAX_JUDGED_TOPICS);
    // A job already saved must be compared, however far down the list it is.
    expect(picked[0].topicId).toBe('saved');
    expect(picked.map((item) => item.topicId)).not.toContain('none');
    expect(picked.map((item) => item.topicId)).not.toContain('now');
  });

  it('ignores the background self-iteration tools', () => {
    expect(isWorkflowTool('agent-signal-skill-management')).toBe(false);
    expect(isWorkflowTool('builtin-self-feedback-intent')).toBe(false);
    expect(isWorkflowTool('lobe-web-browsing')).toBe(true);
    expect(isWorkflowTool(null)).toBe(false);
    expect(toToolKey('lobe-web-browsing', 'search')).toBe('lobe-web-browsing/search');
  });

  /**
   * The user from the issue runs one agent through the same fixed tool flow every day; small
   * per-run differences (an extra lookup) must still count as the same workflow, while a
   * topic sharing a single tool must not.
   */
  it('matches other topics running mostly the same tools, most similar first', () => {
    const current = flow('now', ['excel/read', 'excel/write', 'mail/send', 'web/search']);
    const matches = findMatchingWorkflows(current, [
      flow('now', current.toolKeys),
      flow('older-exact', ['excel/read', 'excel/write', 'mail/send', 'web/search']),
      flow('newer-close', ['excel/read', 'excel/write', 'mail/send']),
      flow('one-shared', ['excel/read', 'image/generate', 'code/run']),
      flow('unrelated', ['image/generate']),
    ]);

    expect(matches.map((match) => match.topicId)).toEqual(['older-exact', 'newer-close']);
  });

  it('needs at least two shared tools even when the sets are tiny', () => {
    const current = flow('now', ['a/x', 'b/y']);

    expect(findMatchingWorkflows(current, [flow('t1', ['a/x'])])).toEqual([]);
    expect(findMatchingWorkflows(current, [flow('t2', ['a/x', 'b/y'])])).toHaveLength(1);
  });
});
