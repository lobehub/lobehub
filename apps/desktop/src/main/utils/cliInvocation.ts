/**
 * Recognise a command line that is nothing but one call to the embedded
 * LobeHub CLI (`lh` / `lobe` / `lobehub`) with literal arguments.
 *
 * The command still runs through the user's shell, so "literal" is defined by
 * what every shell the runner may pick (`/bin/sh`, Git Bash, PowerShell) reads
 * the same way and without running or expanding anything:
 *
 * - words made of letters, digits and `_ . / : = , + @ -`;
 * - single-quoted text with no `'` inside (nor a typographic quote: PowerShell
 *   also opens and closes strings on `‘ ’ ‚ ‛ “ ” „`);
 * - double-quoted text without `$`, backtick, backslash, `%` or `!`, so neither
 *   shell substitutes into it and the Windows `%VAR%` rewrite leaves it alone.
 *
 * Words are separated by spaces or tabs only — a line break would start a
 * second command. Anything else (`;`, `&`, `|`, redirections, `$(…)`, globs,
 * variables, …) makes the command an ordinary shell command.
 */
const BARE = String.raw`[\p{L}\p{N}_./:=,+@-]`;
const SINGLE_QUOTED = "'[^'\\u2018-\\u201E]*'";
const DOUBLE_QUOTED = '"[^"$`\\\\%!\\u2018-\\u201E]*"';
const WORD = `(?:${BARE}|${SINGLE_QUOTED}|${DOUBLE_QUOTED})+`;

const PLAIN_CLI_INVOCATION = new RegExp(
  `^[ \\t]*(?:lh|lobe|lobehub)(?:[ \\t]+${WORD})*[ \\t]*$`,
  'u',
);

export const isPlainCliInvocation = (command: string): boolean =>
  PLAIN_CLI_INVOCATION.test(command);
