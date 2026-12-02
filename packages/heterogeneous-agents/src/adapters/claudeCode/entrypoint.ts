export const CLAUDE_CODE_ENTRYPOINT_ENV = 'CLAUDE_CODE_ENTRYPOINT';
export const CLAUDE_CODE_ENTRYPOINT = 'lobehub';

/**
 * An empty value is a saved opt-out. Unset and legacy custom values use the
 * fixed LobeHub entrypoint.
 */
export const resolveClaudeCodeEntrypoint = (value?: string): typeof CLAUDE_CODE_ENTRYPOINT | '' =>
  value === '' ? '' : CLAUDE_CODE_ENTRYPOINT;

/**
 * Carries the opt-out through the wrapper to the Claude Code spawn. When
 * reporting lobehub, skip the terminal-title request that print mode doesn't need.
 */
export const buildClaudeCodeEntrypointEnv = (value?: string): Record<string, string> => {
  const entrypoint = resolveClaudeCodeEntrypoint(value);
  return {
    ...(entrypoint ? { CLAUDE_CODE_DISABLE_TERMINAL_TITLE: '1' } : {}),
    [CLAUDE_CODE_ENTRYPOINT_ENV]: entrypoint,
  };
};
