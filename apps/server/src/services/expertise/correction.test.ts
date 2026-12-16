import { describe, expect, it } from 'vitest';

import {
  analyzeCorrections,
  applyCorrectionGate,
  type CorrectionMessage,
  detectCorrection,
} from './correction';

const user = (id: string, content: string): CorrectionMessage => ({ content, id, role: 'user' });
const assistant = (id: string, content = 'delivered', failed = false): CorrectionMessage => ({
  content,
  failed,
  id,
  role: 'assistant',
});
const tool = (id: string, failed = false): CorrectionMessage => ({
  content: failed ? '图像生成因连续安全拦截被暂停' : 'ok',
  failed,
  id,
  role: 'tool',
});

describe('detectCorrection', () => {
  it.each([
    ['不对，烫画的排版要居中，不是左对齐'],
    ['你这个成本算错了'],
    ['这个分析太片面了'],
    ['不行，主图还是太花'],
    ['「先确认口径再交付」这条不是我要的'],
    ['重新做一版，应该是按 3 张主图来'],
    ['还是算错了，运费没算'],
    ['「先确认口径」别加这句'],
    ["That's not what I asked for"],
  ])('marks %s as a correction', (text) => {
    expect(detectCorrection(text).isCorrection).toBe(true);
  });

  it.each([
    ['好的，继续写第二部分'],
    ['这个方案行不行？'],
    ['是不是可以先做成本测算'],
    ['如果不行的话就换个模型'],
    ['帮我写 3 条小红书文案'],
    ['我还没用过这个功能'],
    // Acceptance that names the error as gone, or quotes an error message, is not a correction.
    ['很好，现在不会算错了'],
    ['这次没有理解错，可以'],
    ['可以了，现在不再提示 "incorrect password" 了'],
    ['现在没有「报错」了'],
    ['Looks good, nothing is wrong now'],
  ])('leaves %s alone', (text) => {
    expect(detectCorrection(text).isCorrection).toBe(false);
  });

  it('needs two medium signals, not one', () => {
    expect(detectCorrection('改成蓝色').isCorrection).toBe(false);
    expect(detectCorrection('改成 24px').isCorrection).toBe(true);
  });

  it('treats speaking again after a failed turn as a correction', () => {
    expect(detectCorrection('继续', true)).toEqual({
      isCorrection: true,
      signals: ['turn-failed'],
    });
  });
});

describe('analyzeCorrections', () => {
  it('ignores a user message nothing was delivered to yet', () => {
    const { corrections } = analyzeCorrections([user('u1', '不对，我要的是 A')]);
    expect(corrections.size).toBe(0);
  });

  it('finds a correction of the delivery before it', () => {
    const { corrections, gatedMessageIds } = analyzeCorrections([
      user('u1', '排一下烫画'),
      assistant('a1'),
      user('u2', '不对，要居中'),
      assistant('a2'),
    ]);
    expect(corrections.get('u2')).toMatchObject({ failed: false, messageId: 'u2' });
    expect(gatedMessageIds.size).toBe(0);
  });

  it('gates the whole turn when the corrected delivery failed at the tool layer', () => {
    const { corrections, gatedMessageIds } = analyzeCorrections([
      user('u1', '做一张小红书主图'),
      assistant('a1'),
      tool('t1', true),
      tool('t2', true),
      assistant('a2', '生成失败'),
      user('u2', '怎么又不行'),
      assistant('a3'),
    ]);
    expect(corrections.get('u2')?.failed).toBe(true);
    expect([...gatedMessageIds].sort()).toEqual(['a1', 'a2', 'a3', 't1', 't2', 'u2']);
  });

  it('gates a correction whose fix attempt failed', () => {
    const { corrections } = analyzeCorrections([
      user('u1', '写方案'),
      assistant('a1'),
      user('u2', '不对，重来'),
      assistant('a2', '', true),
    ]);
    expect(corrections.get('u2')?.failed).toBe(true);
  });
});

describe('applyCorrectionGate', () => {
  const analysis = analyzeCorrections([
    user('u1', '测算单据成本'),
    assistant('a1'),
    user('u2', '错了，运费没算进去'),
    assistant('a2'),
    user('u3', '做主图'),
    assistant('a3'),
    tool('t3', true),
    user('u4', '还是不行'),
    assistant('a4'),
  ]);

  it('forces an observation resting on a correction to violation', () => {
    const result = applyCorrectionGate(
      [{ outcome: 'pass' as const, sourceMessageId: 'u2', title: 'cost' }],
      analysis,
    );
    expect(result.observations).toEqual([
      { correctionKey: 'u2', outcome: 'violation', sourceMessageId: 'u2', title: 'cost' },
    ]);
    expect(result.overridden).toBe(1);
  });

  it('drops observations resting on a failed turn and reports the incident', () => {
    const result = applyCorrectionGate(
      [
        { outcome: 'violation' as const, sourceMessageId: 'u4' },
        { outcome: 'pass' as const, sourceMessageId: 'a3' },
      ],
      analysis,
    );
    expect(result.observations).toEqual([]);
    expect(result.dropped).toBe(2);
    expect(result.incidents.map((unit) => unit.messageId)).toEqual(['u4']);
  });

  it('drops an unsourced violation when the topic holds a failed turn, keeps a pass', () => {
    const result = applyCorrectionGate(
      [{ outcome: 'violation' as const }, { outcome: 'pass' as const }],
      analysis,
    );
    expect(result.observations).toEqual([{ outcome: 'pass' }]);
  });

  it('leaves observations elsewhere in the topic untouched', () => {
    const result = applyCorrectionGate(
      [{ outcome: 'pass' as const, sourceMessageId: 'a1' }],
      analysis,
    );
    expect(result.observations).toEqual([{ outcome: 'pass', sourceMessageId: 'a1' }]);
    expect(result.overridden).toBe(0);
  });
});
