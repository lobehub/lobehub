import type { ModelRuntimeDiagnostics } from '@lobechat/model-runtime';
import type { LoopAttemptTiming } from '@lobechat/types';

function instant(value?: number) {
  return value !== undefined && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

/** Store only native clock readings. Headers, prompts, credentials, response
 * samples and provider errors must never be copied into the attempt row. */
export function finishTiming(
  adapter: LoopAttemptTiming,
  diagnostics: ModelRuntimeDiagnostics,
  runtimeCalledAtMs?: number,
): LoopAttemptTiming {
  const response = diagnostics.providerResponse;
  return {
    ...adapter,
    runtimeCalledAtMs: instant(runtimeCalledAtMs),
    providerSentAtMs: instant(diagnostics.providerRequest?.sentAt),
    providerResponseAtMs: instant(response?.responseReceivedAt),
    providerFirstEventAtMs: instant(response?.firstEventAt),
    providerFirstOutputAtMs: instant(response?.firstNonWhitespaceOutputAt),
    providerCompletedAtMs: instant(response?.completedAt),
    evidenceReadyAtMs: Date.now(),
  };
}

export function noteOutput(timing: LoopAttemptTiming, kind: 'text' | 'reasoning' | 'tool') {
  const at = Date.now();
  timing.firstUsefulAtMs ??= at;
  if (kind === 'text') timing.firstTextAtMs ??= at;
  timing.lastUsefulAtMs = at;
}
