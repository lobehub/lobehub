// @vitest-environment happy-dom
import type { LoopContext } from '@lobechat/types';
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { LoopAttempts } from './LoopAttempts';
import { LoopRequestUsage, LoopRouteDetails } from './LoopRouteDetails';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, string>) =>
      [key, ...Object.values(values ?? {})].join(' '),
  }),
}));
const usage: NonNullable<LoopContext['usageSummary']> = {
  requests: 4,
  inputReports: 3,
  readReports: 2,
  writeReports: 0,
  costReports: 1,
  inputTokens: 99,
  estimatedInputTokens: 50,
  readTokens: 20,
  readInputTokens: 80,
  hitRate: 0.25,
  costMicros: 0,
};
const calibration: NonNullable<LoopContext['calibration']> = {
  confidence: 'calibrated',
  estimator: 'test',
  prediction: 120,
  rawInput: 100,
  samples: 4,
  source: 'estimated',
  factor: 1.2,
  signedMedian: -0.02,
  p95RelativeError: 0.15,
  zeroSamples: 1,
  absoluteErrorAtZero: 4,
};
afterEach(cleanup);

describe('individual request usage', () => {
  it('reports a single total without inferring the missing output or charging cache reads twice', () => {
    const { container } = render(
      <LoopRequestUsage
        estimated
        disposition={'sent'}
        remaining={20}
        usage={{ source: 'provider', totalTokens: 91, cacheRead: 12 }}
      />,
    );
    expect(container.textContent).toContain('output loop.context.unknown ≈ 20');
    expect(container.textContent).toContain('usage.reported');
    expect(container.textContent).toContain('total 91');
    expect(container.textContent).toContain('cacheRead 12');
    expect(container.textContent).not.toContain('cacheWrite');
    expect(container.textContent).not.toContain('103');
  });
  it('distinguishes an estimated report from a measured zero and an unknown window', () => {
    const { container, rerender } = render(
      <LoopRequestUsage
        estimated
        usage={{ outputTokens: 2, source: 'estimated', totalTokens: 33 }}
      />,
    );
    expect(container.textContent).toContain('output ≈ 2 loop.context.unknown');
    expect(container.textContent).toContain('usage.estimated');
    expect(container.textContent).not.toContain('usage.reported');
    rerender(
      <LoopRequestUsage
        disposition={'sent'}
        estimated={false}
        remaining={0}
        usage={{ source: 'provider', costMicros: 0, outputTokens: 0, cacheRead: 0 }}
      />,
    );
    expect(container.textContent).toContain('output 0 0');
    expect(container.textContent).toContain('usage.cost');
    expect(container.textContent).toContain('cacheRead 0');
    expect(container.textContent).not.toContain('missingUsage');
  });
  it('treats an empty, malformed or partial envelope without counts as missing', () => {
    const { container } = render(
      <LoopRequestUsage
        estimated
        disposition={'sent'}
        usage={{ outputTokens: -1, source: 'provider', totalTokens: '1024' }}
      />,
    );
    expect(container.textContent).toContain('missingUsage');
    expect(container.textContent).not.toContain('usage.reported');
    expect(container.textContent).not.toContain('1024');
  });

  it('keeps the estimated output separate from a reported total and honors reported zero', () => {
    const sample = { source: 'provider', totalTokens: 101, estimatedOutputTokens: 3 };
    const { container, rerender } = render(
      <LoopRequestUsage estimated disposition={'sent'} usage={sample} />,
    );
    expect(container.textContent).toContain('output ≈ 3');
    expect(container.textContent).toContain('total 101');
    rerender(
      <LoopRequestUsage estimated disposition={'sent'} usage={{ ...sample, outputTokens: 0 }} />,
    );
    expect(container.textContent).toContain('output 0');
  });
  it('does not attribute a price calculated from sparse counts to the upstream', () => {
    const { getByText, rerender, queryByText } = render(
      <LoopRequestUsage
        estimated
        disposition={'sent'}
        usage={{ source: 'provider', totalTokens: 101, cacheRead: 23, costMicros: 2 }}
      />,
    );
    expect(getByText(/usage\.reported/).textContent).not.toContain('usage.cost');
    expect(getByText(/usage\.cost/).textContent).toContain('0.000002');
    rerender(
      <LoopRequestUsage
        estimated
        disposition={'sent'}
        usage={{ source: 'provider', costMicros: 0 }}
      />,
    );
    expect(queryByText(/usage\.reported/)).toBeNull();
    expect(getByText(/missingUsage/)).toBeTruthy();
  });
});

describe('route usage', () => {
  it('separates reads without a denominator and estimates from measured output', () => {
    const { container } = render(
      <LoopRouteDetails
        usageSummary={{
          ...usage,
          readReports: 0,
          readInputTokens: undefined,
          readTokens: undefined,
          hitRate: undefined,
          unpairedReadTokens: 23,
          unpairedReadReports: 1,
          outputReports: 2,
          outputTokens: 41,
          estimatedOutputReports: 1,
          estimatedOutputTokens: 3,
        }}
      />,
    );
    expect(container.textContent).toContain('route.unpairedRead 23');
    expect(container.textContent).toContain('route.output 41');
    expect(container.textContent).toContain('route.estimatedOutput 1 3');
    expect(container.textContent).not.toContain('route.hit');
  });
  it('keeps an unreported request separate and uses the measured cache denominator', () => {
    const { container } = render(<LoopRouteDetails usageSummary={usage} />);
    expect(container.querySelector('details')?.open).toBe(false);
    expect(container.querySelector('summary')?.textContent).toContain('route.title');
    expect(container.textContent).toContain('route.input 99');
    expect(container.textContent).toContain('route.estimated 1 50');
    expect(container.textContent).toContain('route.hit 25% 80');
    expect(container.textContent).toContain('route.reports 2 4');
    expect(container.textContent).toContain('route.cost');
    expect(container.textContent).toMatch(/route\.cost \S+ 1 4/);
    expect(container.textContent).not.toContain('cacheWrite');
  });
  it('shows signed error, absolute error and zero-input samples without raising the budget', () => {
    const { container, rerender } = render(<LoopRouteDetails calibration={calibration} />);
    expect(container.textContent).toContain('route.prediction 100 120 test');
    expect(container.textContent).toContain('route.calibrated 4 1.2');
    expect(container.textContent).toContain('route.median -2%');
    expect(container.textContent).toContain('route.p95 15%');
    expect(container.textContent).toContain('route.zero 1 4');
    rerender(
      <LoopRouteDetails
        calibration={{ ...calibration, confidence: 'low', samples: 0, factor: undefined }}
      />,
    );
    expect(container.textContent).toContain('route.uncertain 0');
    expect(container.textContent).not.toContain('route.calibrated');
  });
  it('reserves no height or guessed metrics when the provider supplies none', () => {
    const { container, rerender } = render(<LoopRouteDetails />);
    expect(container.childElementCount).toBe(0);
    rerender(
      <LoopRouteDetails usageSummary={{ ...usage, readInputTokens: undefined, costReports: 0 }} />,
    );
    expect(container.textContent).not.toContain('route.hit');
    expect(container.textContent).not.toContain('route.cost');
  });
});

describe('model attempts in the context panel', () => {
  it('keeps each retry independent, including missing counts and actual zeros', () => {
    const route = { provider: 'p', model: 'm', iterationNo: 8 };
    const { container, getByText } = render(
      <LoopAttempts
        more
        attempts={[
          { ...route, attemptId: 'one', attemptNo: 1, status: 'rejected', total: 88 },
          {
            ...route,
            attemptId: 'two',
            attemptNo: 2,
            status: 'unknown',
            input: 91,
            cached: 12,
            output: 0,
          },
        ]}
      />,
    );
    expect(getByText('loop.context.attempt.more 2')).toBeTruthy();
    expect(getByText('loop.context.attempt.iteration 8 1')).toBeTruthy();
    expect(getByText('loop.context.attempt.iteration 8 2')).toBeTruthy();
    expect(getByText('loop.context.attempt.rejected')).toBeTruthy();
    expect(getByText('loop.context.attempt.unknown')).toBeTruthy();
    expect(container.textContent).toContain(
      'counts loop.context.unknown loop.context.unknown · loop.context.total 88',
    );
    expect(container.textContent).toContain('counts 91 0 · loop.context.cacheRead 12');
    expect(container.textContent).not.toContain('103');
    expect(container.textContent).not.toContain('attempt.sent');
  });
  it('omits the list for an older response or an empty draft', () => {
    const { container } = render(<LoopAttempts />);
    expect(container.textContent).toBe('');
  });
});
