import { loopBrowserTimingSchema } from '@lobechat/types';
import { Registry } from '@prometheus-io/client';
import { describe, expect, it } from 'vitest';

import { installLoopBrowserMetrics, observeLoopBrowserTiming } from './loopBrowser';

const sample = { requestMs: 30, responseMs: 130, terminalMs: 1100, appliedMs: 1120 };

describe('Go browser timing', () => {
  it('rejects high-cardinality fields and invalid or out-of-order offsets', () => {
    for (const input of [
      { prompt: 'no' },
      { operationId: 'op_go' },
      { requestMs: -1 },
      { textMs: Infinity },
      { frameMs: 100 },
      { reloadMs: 100 },
      { reloadMs: 1101 },
      { terminalMs: 1121 },
      { responseMs: 0 },
      { paintMs: 3000 },
      { appliedMs: 604800001 },
    ])
      expect(loopBrowserTimingSchema.safeParse({ ...sample, ...input }).success).toBe(false);
  });

  it('observes seconds only for measured phases and disconnects the active bridge', async () => {
    const registry = new Registry();
    const stop = installLoopBrowserMetrics([registry]);
    try {
      observeLoopBrowserTiming({ ...sample, paintMs: 240, textMs: 195, frameMs: 145 });
      observeLoopBrowserTiming({ ...sample, requestMs: 0, readyMs: 155 });
      observeLoopBrowserTiming({ ...sample, reloadMs: 250 });
      const metrics = await registry.metrics();
      for (const [stat, phase, value] of [
        ['count', 'submit.request', 2],
        ['count', 'reload.submit.request', 1],
        ['sum', 'reload.submit.pagehide', 0.25],
        ['sum', 'reload.submit.applied', 1.12],
        ['sum', 'response.ready', 0.025],
        ['sum', 'response.first_event', 0.015],
        ['sum', 'submit.first_text', 0.195],
        ['sum', 'submit.first_paint', 0.24],
        ['count', 'submit.first_paint', 1],
        ['sum', 'terminal.applied', 0.04],
      ])
        expect(metrics).toContain(
          `lobehub_loop_browser_phase_seconds_${stat}{phase="${phase}"} ${value}`,
        );
      stop();
      observeLoopBrowserTiming(sample);
      expect(await registry.metrics()).toBe(metrics);
    } finally {
      stop();
    }
  });
});
