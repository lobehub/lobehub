// @vitest-environment node
import type { GoalGraphSnapshot } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import { buildTaskInstruction } from '../dispatch';
import type { GoalServiceContext } from '../types';

const graphOf = (requirement: string, problemDescription: string | null) =>
  ({
    goal: { requirement, title: 'Studio' },
    nodes: [{ description: problemDescription, kind: 'problem' }],
  }) as unknown as GoalGraphSnapshot;

const build = (graph: GoalGraphSnapshot) =>
  buildTaskInstruction({} as GoalServiceContext, graph, 'Build home', 'Do it');

describe('buildTaskInstruction original input', () => {
  it("hands the executor the user's original input next to the drafted requirement", () => {
    const original = '基于仓库改造站点 ![mock](https://app.lobehub.com/f/file_1)';
    const instruction = build(graphOf('AI drafted requirement', original));

    expect(instruction).toContain(
      'Overall goal acceptance context (background only): AI drafted requirement',
    );
    expect(instruction).toContain(original);
    expect(instruction.indexOf(original)).toBeLessThan(
      instruction.indexOf('Current Task contract'),
    );
  });

  it('adds nothing when the requirement is already the original text', () => {
    expect(build(graphOf('same', 'same'))).not.toContain("User's original input");
    expect(build(graphOf('same', null))).not.toContain("User's original input");
  });
});
