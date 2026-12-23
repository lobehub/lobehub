import { describe, expect, it } from 'vitest';

import {
  chainSelfEvolutionRouteDecision,
  SELF_EVOLUTION_ROUTE_PROMPT_VERSION,
  SELF_EVOLUTION_ROUTE_TARGETS,
} from './route';

describe('chainSelfEvolutionRouteDecision', () => {
  it('asks one choice over every asset, so the threshold reads a spread distribution', () => {
    const { questions, state } = chainSelfEvolutionRouteDecision({
      text: '  页边距 1cm 左右就行  ',
    });

    expect(Object.keys(questions)).toEqual(['target']);
    expect(questions.target.type).toBe('choice');
    expect(Object.keys(questions.target.criteria).sort()).toEqual(
      [...SELF_EVOLUTION_ROUTE_TARGETS].sort(),
    );
    expect(state).toBe('对话中出现的内容：页边距 1cm 左右就行');
  });

  it('keeps memory narrow: it names what it excludes', () => {
    const { criteria } = chainSelfEvolutionRouteDecision({ text: 'x' }).questions.target;

    // Without these exclusions memory absorbed standards, data and one-off instructions.
    expect(criteria.memory).toContain('不包括');
    expect(criteria.memory).toContain('对工作成果的要求');
    expect(criteria.expertise).toContain('不包括操作步骤');
  });

  it('pins the prompt version the labelled evaluation was run against', () => {
    expect(SELF_EVOLUTION_ROUTE_PROMPT_VERSION).toBe('v1');
  });
});
