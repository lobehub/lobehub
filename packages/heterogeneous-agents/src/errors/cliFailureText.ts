import type { HeteroErrorKind } from './specs';

/**
 * Failure wording that names its cause on its own, whichever CLI printed it.
 *
 * Adapters classify most of these on the device, but a run can still reach the server as a bare
 * `{ message }`: an older CLI release, a failure before the stream started, or an agent whose
 * adapter has no text rules. Quota wording lives in `./cliQuota`.
 */
const CLI_FAILURE_TEXT: { kind: HeteroErrorKind; patterns: readonly RegExp[] }[] = [
  {
    kind: 'auth_required',
    patterns: [
      /no API key for provider route/i,
      /ACP request failed \(authenticate\)/i,
      /\bnot logged in\b/i,
      // The guide text of `HETEROGENEOUS_AGENT_CONFIGS`, stored without its code.
      /\bcould not authenticate\. /i,
      /missing environment variable:\W*\w*(?:KEY|TOKEN)\b/i,
    ],
  },
  {
    kind: 'model_unavailable',
    patterns: [
      /issue with the selected model/i,
      /is not supported when using Codex with a ChatGPT account/i,
      /^Model unavailable: /m,
    ],
  },
  {
    // DeepSeek Harness: `ACP request failed (session/resume): … session is not resumable: <id>`.
    // Claude Code refuses an id that is not one of its own before it looks for the session.
    kind: 'resume_thread_not_found',
    patterns: [
      /session is not resumable/i,
      /--resume requires a valid session id/i,
      /no rollout found for thread id/i,
    ],
  },
  {
    kind: 'cli_not_found',
    patterns: [
      /\bspawn \S+ ENOENT\b/,
      /\bCLI was not found\b/,
      /\bwas not found\. Install it and make sure\b/,
    ],
  },
  {
    kind: 'working_directory_not_found',
    patterns: [/^Working directory does not exist: /m],
  },
  {
    kind: 'cli_outdated',
    patterns: [
      /requires a newer version of Codex/i,
      /^Cannot verify Pi version\b/m,
      /^Pi >= \S+ \(stable\) is required/m,
    ],
  },
  {
    kind: 'network_drop',
    patterns: [
      /ACP request timed out: session\/new/i,
      /getaddrinfo ENOTFOUND/,
      /^(?:TypeError: )?fetch failed$/im,
      /connection error, send a message to continue retrying/i,
      /stream disconnected before completion: Empty response/i,
      /\bECONNREFUSED\b/,
      /\bECONNRESET\b/,
      /\bUnable to connect to API\b/i,
      /stream closed before response\.completed/i,
      // Codex's last retry notice, repeated as the reason it gave up.
      /^Reconnecting\.\.\. /m,
      /\bRPC produced no events for \d+ms/i,
    ],
  },
  {
    // Codex gave up after its own retries. The status alone does not say the plan ran out.
    kind: 'server_throttle',
    patterns: [/exceeded retry limit, last status: 429\b/i],
  },
  {
    kind: 'server_overloaded',
    patterns: [
      /\b529 Overloaded\b/i,
      /\bAPI Error: 5\d{2}\b/,
      /\bSelected model is at capacity\b/i,
    ],
  },
  {
    // Last, so a cause printed along with the exit wins.
    kind: 'cli_crashed',
    patterns: [/\bexited unexpectedly \(code /i],
  },
];

export const classifyCliFailureText = (message: string): HeteroErrorKind | undefined =>
  CLI_FAILURE_TEXT.find(({ patterns }) => patterns.some((pattern) => pattern.test(message)))?.kind;
