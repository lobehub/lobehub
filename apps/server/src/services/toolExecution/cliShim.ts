/**
 * A credentialed CLI wrapper for one sandbox command.
 *
 * The command is left byte-identical. A prelude writes an executable named
 * after the CLI into a fresh directory at the front of `PATH`, whose body
 * assignment-prefixes the credentials onto the real CLI and `exec`s it:
 *
 * ```sh
 * <dirVar>=$(mktemp -d) && trap 'rm -rf …' EXIT && … && cat > …/<name> <<'…' && chmod 700 … && export PATH=…
 * #!/bin/sh
 * TOKEN='…' exec npx -y <package> "$@"
 * …
 * (
 * <original command>
 * )
 * ```
 *
 * It has to be an executable on `PATH`, not a shell function: a function only
 * exists inside the shell that defined it, so `timeout 60 <name> …`,
 * `bash -c '<name> …'`, `xargs <name>` or a Python/Node subprocess — all of
 * which exec the CLI as a program — would never see it. `PATH` is inherited by
 * every descendant, so each of those forms resolves the same credentialed
 * wrapper, while the credential is still emitted exactly once.
 *
 * The credentials are assignment-prefixed INSIDE the wrapper rather than
 * `export`ed around the script. Exporting would put the token in the
 * environment of every command the model wrote, where any later `env`,
 * `echo $TOKEN`, `curl` or child process could read it. Only `PATH` is
 * exported; the token stays scoped to the process the wrapper execs.
 *
 * The sandbox session outlives the command, so the wrapper must not: the EXIT
 * trap deletes it once the script ends, and the command runs in a subshell so
 * its own `trap` or `exit` cannot skip that cleanup. A later command in the
 * same sandbox finds no token on disk. Jobs the command left in the background
 * (`nohup <name> … &`, `(sleep 5; <name> …) &`) may exec the CLI after the
 * script ends, so when there are any, a detached watcher removes the wrapper
 * only once they have all exited — without making the command itself wait for
 * them. A job detached further (`( <name> … & )`, `disown`), or left behind by a
 * command that `exec`s another program (which replaces the subshell and skips
 * its EXIT trap; `exec` is a special builtin a function cannot intercept), is
 * not tracked and may lose the race. If the wrapper cannot be written, the
 * script exits before the command runs rather than letting the CLI fall
 * through to an unauthenticated one.
 */

/**
 * Detached watcher: removes the wrapper once every listed job has exited, or
 * after `maxSeconds`. A finished job counts as exited even while it lingers as
 * a zombie — the Market sandbox's PID 1 (a Python server) never reaps orphans,
 * so `kill -0` alone would keep the watcher, and with it the `runCommand`,
 * alive forever.
 */
const wrapperWatcher = (dir: string, maxSeconds: number) =>
  `(n=0; while read -r p; do ` +
  `while [ "$n" -lt ${maxSeconds} ] && kill -0 "$p" 2>/dev/null; do ` +
  `case "$(cat /proc/"$p"/stat 2>/dev/null)" in *") Z "*) break ;; esac; ` +
  `sleep 1; n=$((n + 1)); done; done < ${dir}/.jobs; rm -rf ${dir}) >/dev/null 2>&1 </dev/null &`;

/**
 * Writes every pid of every job the shell still tracks to `<dir>/.jobs`, one
 * per line. `jobs -p` lists only one pid per job, so a background pipeline
 * whose first member exits early (`printf x | { sleep 1; lh …; } &`) would lose
 * the wrapper under a later member. `jobs -l` lists each pipeline member on its
 * own line in both bash (`[1]+ 123 Running …` / `     124 Running …`) and dash
 * (`[1] + 123 …` / `      124`); the job marker is stripped and the leading pid
 * kept. `jobs` goes through a file rather than a pipe because dash forgets its
 * jobs in a pipeline subshell. Runs inside a single-quoted `trap`, so it must
 * not contain single quotes.
 */
const recordJobPids = (dir: string) =>
  `jobs -l > ${dir}/.jobs; ` +
  String.raw`sed -n "s/^[[][0-9]*[]][ +-]*//; s/^ *\([0-9][0-9]*\).*/\1/p" ` +
  `${dir}/.jobs > ${dir}/.pids; mv ${dir}/.pids ${dir}/.jobs`;

/** POSIX single-quoting, safe for any value including quotes and newlines. */
export const shellSingleQuote = (value: string): string =>
  `'${value.replaceAll("'", String.raw`'\''`)}'`;

export interface CliShimOptions {
  /** The model's command, kept byte-identical inside a subshell. */
  command: string;
  /** Shell variable holding the per-command wrapper directory. */
  dirVar: string;
  /** Heredoc delimiter for the wrapper body; must not occur in `execLine`. */
  eofMarker: string;
  /** Printed to stderr when the wrapper cannot be written. */
  failureMessage: string;
  /**
   * Also define a shell function of the same name. Functions resolve before
   * `PATH`, so an inline `PATH=… <name>` still reaches the wrapper. Only for
   * names that are valid POSIX function names (no `-`): dash rejects others.
   */
  functionShim?: boolean;
  /**
   * Longest the watcher keeps the wrapper for background jobs; set it to the
   * lifetime of the credential the wrapper carries, after which it is inert.
   */
  maxWrapperSeconds: number;
  /** The executable name written onto `PATH` (`lh`, `lark-cli`). */
  name: string;
  /** The wrapper body after the shebang, e.g. `TOKEN='…' exec npx -y pkg "$@"`. */
  wrapperBody: string;
}

export const buildCliShimCommand = ({
  command,
  dirVar,
  eofMarker,
  failureMessage,
  functionShim = false,
  maxWrapperSeconds,
  name,
  wrapperBody,
}: CliShimOptions): string => {
  const dir = `"$${dirVar}"`;
  // Newline-separated (not `;`-separated) so a command whose first line is a
  // comment or a shebang cannot swallow the shim. The heredoc delimiter is
  // quoted, so the wrapper body is written verbatim.
  return [
    [
      `${dirVar}=$(mktemp -d)`,
      // Skipped when a watcher (below) owns the removal.
      `trap '[ -s ${dir}/.jobs ] || rm -rf ${dir}' EXIT`,
      // A trapped signal would otherwise resume the script; exiting runs the
      // EXIT cleanup above.
      `trap 'exit 129' HUP`,
      `trap 'exit 130' INT`,
      `trap 'exit 143' TERM`,
      `cat > ${dir}/${name} <<'${eofMarker}'`,
      `chmod 700 ${dir}/${name}`,
      `export PATH=${dir}:"$PATH"`,
    ].join(' && ') +
      // Without the wrapper the CLI would silently run unauthenticated, so
      // stop before any of the command runs.
      ` || { echo ${shellSingleQuote(failureMessage)} >&2; exit 1; }`,
    '#!/bin/sh',
    wrapperBody,
    eofMarker,
    // A subshell, so the command's own `trap … EXIT` or `exit` cannot skip the
    // outer cleanup, and it exits with the command's own status. Jobs it left
    // in the background may still exec the CLI, so instead of joining them
    // (which would block on a long-lived server) a detached watcher removes the
    // wrapper once they have all exited. That hand-off runs from the
    // subshell's EXIT trap so an `exit` or `set -e` in the command cannot skip
    // it; a command that replaces this trap only loses the hand-off, never the
    // cleanup.
    '(',
    `trap '${recordJobPids(dir)}; if [ -s ${dir}/.jobs ]; then ${wrapperWatcher(dir, maxWrapperSeconds)} fi' EXIT`,
    ...(functionShim ? [`${name}() { ${dir}/${name} "$@"; }`] : []),
    command,
    ')',
  ].join('\n');
};
