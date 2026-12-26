import { describe, expect, it } from 'vitest';

import { isExtendParamOffered, normalizeExtendParamsValue } from '../ExtendParamsSelect';

describe('ExtendParamsSelect', () => {
  describe('isExtendParamOffered', () => {
    it('should hide the reasoning switch for models that cannot stop thinking', () => {
      expect(isExtendParamOffered('enableReasoning', { model: 'claude-fable-5-2' })).toBe(false);
      expect(isExtendParamOffered('enableReasoning', { model: 'claude-opus-5-5' })).toBe(false);
      expect(isExtendParamOffered('disableContextCaching', { model: 'claude-fable-5-2' })).toBe(
        true,
      );
    });

    it('should keep the reasoning switch for every other model', () => {
      expect(isExtendParamOffered('enableReasoning', { model: 'claude-sonnet-5' })).toBe(true);
      expect(isExtendParamOffered('enableReasoning', { model: 'qwen3-max' })).toBe(true);
      expect(isExtendParamOffered('enableReasoning', {})).toBe(true);
    });

    it('should keep an already declared switch listed so it can be removed', () => {
      expect(
        isExtendParamOffered('enableReasoning', {
          model: 'claude-fable-5-2',
          value: ['enableReasoning'],
        }),
      ).toBe(true);
    });
  });

  describe('normalizeExtendParamsValue', () => {
    const definitionMap = new Map([
      ['enableReasoning', { key: 'enableReasoning' }],
      ['reasoningMode', { key: 'reasoningMode' }],
      ['reasoningBudgetToken', { key: 'reasoningBudgetToken' }],
    ]) as any;

    it('should keep an explicit empty array when cleared', () => {
      expect(normalizeExtendParamsValue([], definitionMap)).toEqual([]);
      expect(normalizeExtendParamsValue(undefined, definitionMap)).toEqual([]);
    });

    it('should filter unsupported extend params while keeping valid values', () => {
      expect(
        normalizeExtendParamsValue(
          ['enableReasoning', 'unsupportedParam', 'reasoningMode', 'reasoningBudgetToken'] as any,
          definitionMap,
        ),
      ).toEqual(['enableReasoning', 'reasoningMode', 'reasoningBudgetToken']);
    });
  });
});
