import { describe, expect, it } from 'vitest';

import { chainSelfEvolutionSameJobDecision } from './sameJob';

const job = (title: string, request = '') => ({ request, title, tools: ['runCommand'] });

describe('chainSelfEvolutionSameJobDecision', () => {
  it('asks one boolean per candidate, keyed in input order', () => {
    const { keys, questions, state } = chainSelfEvolutionSameJobDecision({
      candidates: [job('草莓烫画排版', '草莓那套也排一下'), job('小红书主图')],
      current: job('水果派烫画排版', '排成 57cm 宽'),
    });

    expect(keys).toEqual(['C1', 'C2']);
    expect(Object.keys(questions)).toEqual(keys);
    expect(questions.C2).toMatchObject({ type: 'boolean' });
    expect(questions.C2.instructions).toContain('会话 C2');
    expect(state.indexOf('水果派烫画排版')).toBeLessThan(state.indexOf('草莓烫画排版'));
    expect(state).toContain('会话 C1\n标题：草莓烫画排版\n用户的要求：草莓那套也排一下');
  });

  it('says so when a conversation opened without text, instead of leaving a blank', () => {
    const { state } = chainSelfEvolutionSameJobDecision({
      candidates: [job('')],
      current: job('A'),
    });

    expect(state).toContain('标题：（无）\n用户的要求：（无文字）');
  });
});
