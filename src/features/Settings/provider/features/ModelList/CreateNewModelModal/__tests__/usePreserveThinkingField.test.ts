/**
 * @vitest-environment happy-dom
 */
import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { useAiInfraStore } from '@/store/aiInfra';

import { usePreserveThinkingField } from '../usePreserveThinkingField';

const revalidate = vi.fn();
const error = new Error('429');

const field = (modelReasoningConfigMap: object, sync: object = {}) => {
  useAiInfraStore.setState({
    modelReasoningConfigMap,
    useFetchAiModelReasoningConfig: vi.fn(() => ({ isValidating: false, revalidate, ...sync })),
  } as never);

  return renderHook(() => usePreserveThinkingField('m', 'p')).result.current;
};

describe('usePreserveThinkingField', () => {
  it('waits for the saved choice instead of showing the default as chosen', () => {
    expect(field({})).toMatchObject({ checked: false, disabled: true, loadError: undefined });
  });

  it('is on when nothing is saved', () => {
    expect(field({ 'p/m': {} })).toMatchObject({ checked: true, disabled: false });
  });

  it('stays off when the user turned it off', () => {
    expect(field({ 'p/m': { preserveThinking: false } })).toMatchObject({
      checked: false,
      disabled: false,
    });
  });

  it('offers a retry when the saved choice failed to load', () => {
    expect(field({}, { error })).toMatchObject({
      checked: false,
      disabled: true,
      loadError: error,
      retry: revalidate,
    });
  });

  it('keeps the loaded choice usable when a later refresh fails', () => {
    expect(field({ 'p/m': { preserveThinking: true } }, { error })).toMatchObject({
      checked: true,
      disabled: false,
      loadError: undefined,
    });
  });
});
