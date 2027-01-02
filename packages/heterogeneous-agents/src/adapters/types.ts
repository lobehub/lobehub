import type { AgentSteerCapability } from '@lobechat/types';

import type { HeterogeneousProviderBindingProtocol } from '../providerBinding/types';

/**
 * How `lh`/desktop proves an executable on PATH is the right CLI before using it.
 * Read by `spawn/resolveCliCommand.ts`.
 */
export interface HarnessCliDetection {
  validateFlag?: string;
  /** Capability-probe argv. Defaults to `--help`. */
  validateHelpArgs?: readonly string[];
  /** Additional `--help` markers that must all be present after version validation. */
  validateHelpKeywords?: readonly string[];
  validateKeywords?: readonly string[];
  validatePattern?: RegExp;
  versionFlag?: string;
}

/**
 * Where the endpoint of a bound LobeHub provider comes from when the provider has no base URL.
 *
 * - `responses-default`: only OpenAI Responses falls back to the provider's public endpoint and
 *   fails without one; other protocols let the CLI use its own default.
 * - `required`: every protocol falls back to the provider's public endpoint and fails without one.
 * - `first-party-default`: the CLI only knows the wire protocol, so a missing endpoint is allowed
 *   only for the protocol's first-party provider (Anthropic Messages → `anthropic`, Chat
 *   Completions → `openai`).
 */
export type HarnessProviderEndpointPolicy =
  'first-party-default' | 'required' | 'responses-default';

/** The harness can run on a LobeHub provider the user selects instead of its own login. */
export interface HarnessProviderBinding {
  endpointPolicy: HarnessProviderEndpointPolicy;
  /** Wire protocols the CLI can speak, in preference order. */
  protocols: readonly HeterogeneousProviderBindingProtocol[];
}

/** The harness can run on LobeHub's server-default models through the gateway ingress. */
export interface HarnessServerDefault {
  ingress: 'anthropic-messages' | 'openai-responses';
  tokenHeader: 'bearer' | 'x-api-key';
}

/**
 * Static facts about one agent type. Pure data, safe to import in the browser; launch and
 * session code stays in the harness's Node-only files.
 */
export interface HarnessDefinition<T extends string = string> {
  /**
   * The launch appends LobeHub's system prompt (`buildHeterogeneousSystemPrompt`: the LobeHub
   * identity line, run rules and the agent's core instruction) to the CLI's own, as Claude Code
   * does with `--append-system-prompt-file`. Absent: the CLI runs on its own system prompt
   * alone, and settings hide the core instruction.
   */
  appendsSystemPrompt?: boolean;
  /** Executable probe for local CLI types; absent for protocol runtimes and SDK variants. */
  cliDetection?: HarnessCliDetection;
  /**
   * The input builder turns image blocks into something the CLI reads (stream-json base64,
   * `--image`, `--file`, ACP image parts, …). Text-only harnesses throw on image blocks or drop
   * them, so a new harness opts in only once it serialises images.
   */
  imageInput: boolean;
  providerBinding?: HarnessProviderBinding;
  serverDefault?: HarnessServerDefault;
  /** The selected model is passed when the session starts instead of per prompt. */
  sessionInitialModel: boolean;
  /**
   * Whether a server-dispatched run (`lh hetero exec` on a device or cloud
   * sandbox) accepts follow-up messages mid-run:
   * - `'supported'`: always accepts live steer.
   * - `'runtime'`: depends on the runtime chosen or negotiated at run start
   *   (Codex app-server vs `codex exec`, Devin ACP `midTurnPrompts`).
   * - `'unsupported'` (default when omitted): takes no input mid-run.
   */
  steer?: AgentSteerCapability;
  type: T;
}
