/** Version and argument checks shared by the Claude Code spawn helpers. */

// Only start at the beginning of a digit run. Otherwise a malformed banner
// retries the match at every digit, taking quadratic time on long numeric runs.
const parseVersion = (version: string) =>
  version
    .match(/(?<!\d)(\d+)\.(\d+)\.(\d+)/)
    ?.slice(1, 4)
    .map(Number);

/**
 * Whether a reported Claude Code version is at least `minimum`; unknown means
 * no, so a flag an older release would reject is never passed on a guess.
 */
export const isClaudeCodeVersionAtLeast = (
  version: string | undefined,
  minimum: string,
): boolean => {
  const actual = version ? parseVersion(version) : undefined;
  if (!actual) return false;

  const floor = parseVersion(minimum)!;
  const differing = actual.findIndex((part, index) => part !== floor[index]);
  return differing === -1 || actual[differing] > floor[differing];
};

/** Whether `args` passes `flag`, as `--flag value` or `--flag=value`. */
export const hasCliFlag = (args: readonly string[], flag: string): boolean =>
  args.some((arg) => arg === flag || arg.startsWith(`${flag}=`));
