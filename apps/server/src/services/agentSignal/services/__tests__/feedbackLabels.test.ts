import { describe, expect, it } from 'vitest';

import { toFeedbackLabels, toFeedbackResult, toLearningResult } from '../feedbackLabels';

type Output = Parameters<typeof toFeedbackLabels>[0];

const output = (overrides: Partial<Output> = {}): Output => ({
  also: [],
  aspect: null,
  emotion: 'calm',
  reaction: 'proceed',
  ...overrides,
});
/** The labels an ordinary user message with this model output gets. */
const labels = (overrides: Partial<Output> = {}) => toFeedbackLabels(output(overrides), 'hi');

describe('toFeedbackResult', () => {
  it.each([
    ['approve', 'satisfied'],
    ['correct', 'not_satisfied'],
    ['give_up', 'not_satisfied'],
    ['proceed', 'neutral'],
    ['instruct', 'neutral'],
    ['set_rule', 'neutral'],
    ['choose', 'neutral'],
    ['provide', 'neutral'],
    ['follow_up', 'unstated'],
    ['other', 'unstated'],
    ['not_user', null],
  ] as const)('maps %s to %s', (reaction, expected) => {
    expect(toFeedbackResult(labels({ reaction }))).toBe(expected);
  });

  it('counts a correction said along the way', () => {
    expect(toFeedbackResult(labels({ also: ['correct'], reaction: 'follow_up' }))).toBe(
      'not_satisfied',
    );
  });

  it('keeps a format-only correction out of dissatisfaction, unless the user is upset', () => {
    const format = { aspect: 'format', reaction: 'correct' } as const;
    expect(toFeedbackResult(labels(format))).toBe('neutral');
    expect(toFeedbackResult(labels({ ...format, emotion: 'frustrated' }))).toBe('not_satisfied');
    expect(toFeedbackResult(labels({ ...format, aspect: 'content' }))).toBe('not_satisfied');
  });

  it('lets tone decide when the action says nothing, and dissatisfaction win over praise', () => {
    expect(toFeedbackResult(labels({ emotion: 'frustrated' }))).toBe('not_satisfied');
    expect(toFeedbackResult(labels({ emotion: 'positive', reaction: 'choose' }))).toBe('satisfied');
    expect(toFeedbackResult(labels({ also: ['correct'], reaction: 'approve' }))).toBe(
      'not_satisfied',
    );
  });
});

describe('toLearningResult', () => {
  it('keeps preferences and requirements worth learning from', () => {
    expect(toLearningResult(labels({ reaction: 'set_rule' }))).toBe('not_satisfied');
    expect(toLearningResult(labels({ also: ['instruct'] }))).toBe('not_satisfied');
    expect(toLearningResult(labels({ aspect: 'format', reaction: 'correct' }))).toBe(
      'not_satisfied',
    );
    // "Much better, keep this structure" reinforces what already works.
    expect(toLearningResult(labels({ also: ['set_rule'], reaction: 'approve' }))).toBe('satisfied');
  });

  it('learns nothing from a question, plain progress or a message nobody wrote', () => {
    for (const reaction of ['follow_up', 'proceed', 'not_user', 'other'] as const)
      expect(toLearningResult(labels({ reaction }))).toBe('neutral');
  });
});

describe('toFeedbackLabels', () => {
  it('puts the main reaction first and drops repeats and whole-message reactions', () => {
    expect(labels({ also: ['proceed', 'correct', 'correct', 'other', 'not_user'] })).toEqual({
      emotion: ['calm'],
      reaction: ['proceed', 'correct'],
    });
  });

  it('keeps an aspect only where there is a correction or requirement', () => {
    expect(labels({ aspect: 'content' })).not.toHaveProperty('aspect');
    expect(labels({ also: ['correct'], aspect: 'format' }).aspect).toEqual(['format']);
  });

  it('never reads a repository event as the user, but does read a tagged speaker', () => {
    const raw = output({ aspect: 'content', emotion: 'frustrated', reaction: 'correct' });
    expect(toFeedbackLabels(raw, '<scmEvent kind="ci_failed">')).toEqual({
      reaction: ['not_user'],
    });
    expect(toFeedbackLabels(raw, '<speaker id="U1" />\n不对').reaction).toEqual(['correct']);
  });
});
