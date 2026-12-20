// @vitest-environment happy-dom
import type { LoopContext } from '@lobechat/types';
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { LoopRouteDetails } from './LoopRouteDetails';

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

describe('route usage', () => {
  it('keeps an unreported request separate and uses the measured cache denominator', () => {
    const { container } = render(<LoopRouteDetails usageSummary={usage} />);
    expect(container.querySelector('details')?.open).toBe(false);
    expect(container.querySelector('summary')?.textContent).toContain('route.title');
    expect(container.textContent).toContain('route.input 99');
    expect(container.textContent).toContain('route.estimated 1 50');
    expect(container.textContent).toContain('route.hit 25% 80');
    expect(container.textContent).toContain('route.reports 2 4');
    expect(container.textContent).toContain('route.cost');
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
