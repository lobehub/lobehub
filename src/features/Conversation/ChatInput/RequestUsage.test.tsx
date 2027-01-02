// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { LlmCalls } from './LlmCalls';
import { RequestUsage } from './RequestUsage';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, string>) =>
      [key, ...Object.values(values ?? {})].join(' '),
  }),
}));
afterEach(cleanup);

const text = (usage?: Parameters<typeof RequestUsage>[0]['usage']) =>
  render(<RequestUsage usage={usage} />).container.textContent;

describe('the usage of the last request', () => {
  it('is what the provider counted, with cache reads as a part of the input', () => {
    const shown = text({
      inputCachedTokens: 5,
      totalInputTokens: 900,
      totalOutputTokens: 30,
      totalTokens: 930,
    });
    expect(shown).toContain('inputTokens900');
    expect(shown).toContain('outputTokens30');
    expect(shown).toContain('cachedTokens5');
    expect(shown).toContain('total 930');
    expect(shown).not.toContain('missingUsage');
  });
  it('does not infer what was not reported, and keeps a reported zero', () => {
    const total = text({ totalTokens: 91 });
    expect(total).toContain('outputTokensturn.context.unknown');
    expect(total).toContain('cachedTokensturn.context.unknown');
    cleanup();
    const zero = text({ inputCachedTokens: 0, totalOutputTokens: 0 });
    expect(zero).toContain('outputTokens0');
    expect(zero).toContain('cachedTokens0');
  });
  it.each([undefined, {}])('says when nothing was reported: %s', (usage) => {
    expect(text(usage)).toContain('missingUsage');
  });
});

describe('model calls in the context panel', () => {
  it('shows each with its own counts, including missing ones and actual zeros', () => {
    const route = { model: 'm', provider: 'p' };
    const { container, getByText } = render(
      <LlmCalls
        more
        llmCalls={[
          { ...route, iterationNo: 8, llmCallId: 'one', total: 88 },
          { ...route, cached: 12, input: 91, iterationNo: 9, llmCallId: 'two', output: 0 },
        ]}
      />,
    );
    expect(getByText('turn.context.llmCall.more 2')).toBeTruthy();
    expect(getByText('turn.context.llmCall.iteration 8')).toBeTruthy();
    expect(getByText('turn.context.llmCall.iteration 9')).toBeTruthy();
    expect(container.textContent).toContain(
      'counts turn.context.unknown turn.context.unknown · turn.context.total 88',
    );
    expect(container.textContent).toContain('counts 91 0 · turn.context.cacheRead 12');
    expect(container.textContent).not.toContain('103');
    expect(container.textContent).not.toContain('llmCall.sent');
  });
  it('omits the list for an older response or an empty draft', () => {
    const { container } = render(<LlmCalls />);
    expect(container.textContent).toBe('');
  });
});
