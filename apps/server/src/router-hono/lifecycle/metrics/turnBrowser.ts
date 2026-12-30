import type { TurnBrowserTiming } from '@lobechat/types';
import { Histogram, type Registry } from '@prometheus-io/client';

const KEY = Symbol.for('lobehub.turnBrowserTiming');
type Observer = (timing: TurnBrowserTiming) => void;
const bridge = globalThis as typeof globalThis & { [KEY]?: Observer };

/** The user-reported clock never contributes to server service-level metrics.
 * Operation, user, topic and model identifiers stay out of the labels. */
export function installTurnBrowserMetrics(registers: Registry[]) {
  const histogram = new Histogram({
    name: 'lobehub_agent_runtime_browser_phase_seconds',
    help: 'Client-reported durations for committed Go turns, measured from composer submission in the initiating browser.',
    buckets: [
      0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 20, 30, 60, 120, 300, 600, 1800, 3600,
      7200,
    ],
    labelNames: ['phase'] as const,
    registers,
  });
  const observe: Observer = (t) => {
    // A page reload includes browser boot and resubscription. Keep it out
    // of the uninterrupted baseline without introducing per-id labels.
    const phase = (label: string, ms: number) =>
      histogram.observe({ phase: t.reloadMs === undefined ? label : 'reload.' + label }, ms / 1000);
    if (t.reloadMs !== undefined) phase('submit.pagehide', t.reloadMs);
    // Navigation is an observed cutoff. It does not establish UI completion.
    if (t.appliedMs === undefined) {
      if (t.exitMs !== undefined) phase('terminal.pagehide', t.exitMs - t.terminalMs);
      return;
    }
    phase('submit.request', t.requestMs);
    phase('request.response', t.responseMs - t.requestMs);
    if (t.readyMs !== undefined) phase('response.ready', t.readyMs - t.responseMs);
    if (t.frameMs !== undefined) phase('response.first_event', t.frameMs - t.responseMs);
    if (t.textMs !== undefined) phase('submit.first_text', t.textMs);
    if (t.paintMs !== undefined) phase('submit.first_paint', t.paintMs);
    phase('terminal.applied', t.appliedMs - t.terminalMs);
    phase('submit.applied', t.appliedMs);
  };
  bridge[KEY] = observe;
  return () => {
    if (bridge[KEY] === observe) delete bridge[KEY];
  };
}

export const observeTurnBrowserTiming = (timing: TurnBrowserTiming) => bridge[KEY]?.(timing);
