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
      /missing environment variable:\W*\w*(?:KEY|TOKEN)\b/i,
    ],
  },
  {
    kind: 'model_unavailable',
    patterns: [
      /issue with the selected model/i,
      /is not supported when using Codex with a ChatGPT account/i,
    ],
  },
  {
    // DeepSeek Harness: `ACP request failed (session/resume): … session is not resumable: <id>`
    kind: 'resume_thread_not_found',
    patterns: [/session is not resumable/i],
  },
  {
    kind: 'cli_not_found',
    patterns: [/\bspawn \S+ ENOENT\b/],
  },
  {
    kind: 'network_drop',
    patterns: [
      /ACP request timed out: session\/new/i,
      /getaddrinfo ENOTFOUND/,
      /^(?:TypeError: )?fetch failed$/im,
      /connection error, send a message to continue retrying/i,
    ],
  },
];

export const classifyCliFailureText = (message: string): HeteroErrorKind | undefined =>
  CLI_FAILURE_TEXT.find(({ patterns }) => patterns.some((pattern) => pattern.test(message)))?.kind;
