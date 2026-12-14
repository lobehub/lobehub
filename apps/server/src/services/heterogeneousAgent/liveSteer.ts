import type { AgentStreamEvent } from '@lobechat/agent-gateway-client';

/**
 * Operation metadata key recording whether a CLI run takes messages mid-run: `true` once its
 * session takes follow-ups live (Claude Code's live input, Codex app-server, Antigravity),
 * `false` when its session takes no input, so whatever waits behind it waits for its end. Absent
 * while unknown (a run whose producer has not said, or one that predates the marker).
 */
export const LIVE_STEER_METADATA_KEY = 'liveSteer';

/**
 * What a batch says about its run's live steer: the `liveSteer` its producer marks on the first
 * main `stream_start` (`withHeteroSteer`), `true` or `false`. Undefined when the batch says
 * nothing; a subagent's `stream_start` never speaks for the run.
 */
export const findLiveSteer = (events: AgentStreamEvent[]): boolean | undefined => {
  for (const event of events) {
    if (event.type !== 'stream_start' || event.data?.subagent) continue;
    const liveSteer = event.data?.liveSteer;
    if (typeof liveSteer === 'boolean') return liveSteer;
  }
};
