export const CLAUDE_CODE_ENTRYPOINT_ENV = 'CLAUDE_CODE_ENTRYPOINT';
export const CLAUDE_CODE_ENTRYPOINT = 'lobehub';

/**
 * Fixed entrypoint environment for Claude Code runs.
 *
 * `claude -p` reports the `sdk-cli` entrypoint (the Agent SDK `sdk-ts`), and
 * that entrypoint's usage weighs about twice as much against a subscription's
 * 5-hour window. Report `lobehub` instead (`cli` would be rewritten to
 * `sdk-cli` in print mode). Any entrypoint other than `sdk-cli` also makes
 * Claude Code spend an extra model request naming the terminal title, so
 * turn that off as well.
 */
export const CLAUDE_CODE_ENTRYPOINT_PRESET_ENV: Readonly<Record<string, string>> = {
  CLAUDE_CODE_DISABLE_TERMINAL_TITLE: '1',
  [CLAUDE_CODE_ENTRYPOINT_ENV]: CLAUDE_CODE_ENTRYPOINT,
};
