import {
  createRunJwtFile,
  LOBEHUB_JWT_FILE_ENV,
  refreshRunJwtFiles,
} from '../../spawn/runJwtFile';

export { LOBEHUB_JWT_FILE_ENV } from '../../spawn/runJwtFile';

/**
 * Codex does not hand its own process env to the commands it runs: every shell
 * command gets an env built from `[shell_environment_policy]` (codex-rs
 * `protocol/src/shell_environment.rs` `populate_env`). With `inherit = "core"`
 * only PATH/HOME/USER/… survive, so the LobeHub run context injected into the
 * Codex process never reaches `lh` inside the agent's shell. `set` entries are
 * applied after `inherit` and the default/custom excludes, so passing the
 * context as `-c shell_environment_policy.set.<KEY>=<value>` reaches the shell
 * under every `inherit` mode while leaving the user's own policy untouched.
 * (`include_only` still filters `set` entries; a user who narrows the shell
 * env that far has opted out of passing anything through.)
 */
export const CODEX_LOBEHUB_CONTEXT_ENV_KEYS = [
  'LOBEHUB_AGENT_ID',
  'LOBEHUB_ASSISTANT_MESSAGE_ID',
  // The desktop's bundled `lh`, for shells that resolve an older global one first.
  'LOBEHUB_CLI',
  'LOBEHUB_OPERATION_ID',
  'LOBEHUB_SERVER',
  'LOBEHUB_TASK_ID',
  'LOBEHUB_TOPIC_ID',
  'LOBEHUB_WORKSPACE_ID',
] as const;

const CODEX_SHELL_ENV_SET_PREFIX = 'shell_environment_policy.set.';

/**
 * Encode a value as a TOML basic string. Codex parses a `-c` value as TOML
 * first and only falls back to the raw text (with surrounding quotes stripped)
 * when that fails, so an unquoted URL or an id that happens to be valid TOML
 * (`123`, `true`) would be misread. Escaping `"`, `\` and every control
 * character as `\uXXXX` yields a string TOML and JSON parse identically, which
 * also keeps the desktop app-server path (`parseConfigValue` → JSON.parse)
 * consistent.
 */
export const toTomlBasicString = (value: string): string => {
  let encoded = '"';
  for (const char of value) {
    const code = char.codePointAt(0)!;
    if (char === '"' || char === '\\') encoded += `\\${char}`;
    else if (code < 0x20 || code === 0x7f) encoded += `\\u${code.toString(16).padStart(4, '0')}`;
    else encoded += char;
  }
  return `${encoded}"`;
};

export const buildCodexShellEnvSetArgs = (key: string, value: string): string[] => [
  '-c',
  `${CODEX_SHELL_ENV_SET_PREFIX}${key}=${toTomlBasicString(value)}`,
];

/**
 * `-c` overrides that forward the non-secret LobeHub run context present in
 * `env` into Codex's shell commands. Never includes `LOBEHUB_JWT`.
 */
export const buildCodexLobeHubContextArgs = (env: Record<string, string | undefined>): string[] =>
  CODEX_LOBEHUB_CONTEXT_ENV_KEYS.flatMap((key) => {
    const value = env[key];
    return value ? buildCodexShellEnvSetArgs(key, value) : [];
  });

export interface CodexJwtFile {
  /** `-c` override exposing the file path as `LOBEHUB_JWT_FILE` in Codex's shell. */
  args: string[];
  /** Remove the file and its private directory. Idempotent and never throws. */
  cleanup: () => Promise<void>;
  path: string;
}

/**
 * Rewrite every live per-run JWT file with a renewed token.
 * Alias of {@link refreshRunJwtFiles} kept for compatibility.
 */
export const refreshCodexJwtFiles = (jwt: string): Promise<void> => refreshRunJwtFiles(jwt);

/**
 * Write a Codex run's JWT to a private 0600 file and return the matching
 * `-c shell_environment_policy.set.LOBEHUB_JWT_FILE=...` args.
 */
export const createCodexJwtFile = async (jwt: string): Promise<CodexJwtFile> => {
  const file = await createRunJwtFile(jwt);
  return {
    args: buildCodexShellEnvSetArgs(LOBEHUB_JWT_FILE_ENV, file.path),
    cleanup: file.cleanup,
    path: file.path,
  };
};
