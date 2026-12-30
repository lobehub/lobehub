import { describe, expect, it } from 'vitest';

import { answerButtonProps } from '../answerButtonProps';

describe('answerButtonProps', () => {
  it('makes the advised action of a plain decision brief a primary button', () => {
    expect(answerButtonProps('reject', { recommendedActionKey: 'reject' }).type).toBe('primary');
    expect(answerButtonProps('approve', { recommendedActionKey: 'reject' }).type).toBe('default');
  });

  it('keeps every answer outlined when nothing is advised', () => {
    expect(answerButtonProps('approve', {}).type).toBe('default');
  });

  it('fills the advised answer of a goal brief and quiets the rest', () => {
    const options = { labelsLocalized: true, recommendedActionKey: 'approve' };
    expect(answerButtonProps('approve', options).type).toBe('fill');
    expect(answerButtonProps('changes', options).type).toBe('text');
  });
});
