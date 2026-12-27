/**
 * @vitest-environment happy-dom
 */
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useAiInfraStore } from '@/store/aiInfra';

import PreserveThinkingField from '../PreserveThinkingField';

const renderField = (modelReasoningConfigMap: object) => {
  useAiInfraStore.setState({ modelReasoningConfigMap } as never);
  render(<PreserveThinkingField modelId={'m'} provider={'p'} />);
  const checkbox = screen.getByRole('checkbox');
  return {
    checked: checkbox.getAttribute('aria-checked') === 'true',
    disabled:
      checkbox.hasAttribute('disabled') || checkbox.getAttribute('aria-disabled') === 'true',
  };
};

describe('PreserveThinkingField', () => {
  beforeEach(() => {
    useAiInfraStore.setState({ useFetchAiModelReasoningConfig: vi.fn() } as never);
  });

  it('waits for the saved choice instead of showing the default as chosen', () => {
    expect(renderField({})).toEqual({ checked: false, disabled: true });
  });

  it('is on when nothing is saved', () => {
    expect(renderField({ 'p/m': {} })).toEqual({ checked: true, disabled: false });
  });

  it('stays off when the user turned it off', () => {
    expect(renderField({ 'p/m': { preserveThinking: false } })).toEqual({
      checked: false,
      disabled: false,
    });
  });
});
