/**
 * Standard repeat/progress signal a tool may attach to its execution result so
 * the runtime repeat guard can reason about tool semantics without hardcoding
 * tool names, private text formats, or argument parsers.
 */
export interface ToolRepeatSignal {
  /**
   * Tool-defined normalized semantic action key (e.g. a command name with
   * coarse-bucketed coordinates). When provided, the runtime groups repeated
   * calls under this key instead of raw arguments.
   */
  actionKey?: string;
  /**
   * Semantic outcome of the call:
   * - `'noop'`: call succeeded technically, but made no state change
   * - `'polling'`: legitimate status/wait poll (suppresses unchanged-result reminders)
   * - `'progress'`: call made real progress
   */
  effect?: 'noop' | 'polling' | 'progress';
  /**
   * Optional tool-authored guidance shown to the model when repeats or no-ops
   * accumulate.
   */
  hint?: string;
  /**
   * Tool-defined normalized result key with volatile telemetry stripped (e.g.
   * run IDs, timestamps, or echoed raw coordinates). When provided, the runtime
   * compares results using this key instead of raw content.
   */
  resultKey?: string;
  /**
   * Optional literal token (e.g. a subcommand name on a multiplexed tool API)
   * used to scope pre-execution `actionKey` circuit-breaking to calls carrying
   * that token in their arguments so distinct recovery commands on the same
   * API are never blocked.
   */
  scope?: string;
}

/**
 * Reserved key under `pluginState` used to persist {@link ToolRepeatSignal}
 * across message reloads and the Go runtime host boundary without schema or
 * proto changes.
 */
export const TOOL_REPEAT_SIGNAL_STATE_KEY = '_repeatSignal';

/**
 * Merges a {@link ToolRepeatSignal} into `pluginState` at persistence and wire
 * boundaries while leaving `state` untouched when no signal is present.
 */
export const withRepeatSignalState = <T>(
  state: T,
  repeatSignal?: ToolRepeatSignal,
): T | Record<string, any> => {
  if (!repeatSignal) return state;
  if (state && typeof state === 'object' && !Array.isArray(state)) {
    return { ...(state as Record<string, any>), [TOOL_REPEAT_SIGNAL_STATE_KEY]: repeatSignal };
  }
  return { [TOOL_REPEAT_SIGNAL_STATE_KEY]: repeatSignal };
};
