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

/** A shell started to run its next argument as a script: `bash -lc`, `sh -c`, `zsh -ic`. */
const SHELL_DASH_C =
  /(?:^|[\s;&|(`{])(?:ba|z|da|k)?sh(?:[\t ]+-[A-Za-z]+)*[\t ]+-[A-Za-z]*c[\t ]*$/;

/** Command substitutions, the only part of a double-quoted string the shell runs. */
const SUBSTITUTION = /\$\([^)]*\)|`[^`]*`/g;

const blank = (text: string) => text.replaceAll(/[^\n]/g, '_');

/**
 * Replace the quoted text of a command line with `_` so that only what the
 * shell would run is left to look at. A string the shell is told to run
 * (`bash -lc '…'`) is kept as a script of its own, and so are the `$(…)` and
 * backtick substitutions inside a double-quoted string.
 */
const maskQuotedText = (command: string): string => {
  let out = '';
  let i = 0;
  while (i < command.length) {
    const char = command[i];
    if (char === '\\') {
      out += blank(command.slice(i, i + 2));
      i += 2;
      continue;
    }
    if (char !== "'" && char !== '"') {
      out += char;
      i += 1;
      continue;
    }

    let end = i + 1;
    while (end < command.length && command[end] !== char) {
      end += char === '"' && command[end] === '\\' ? 2 : 1;
    }
    const inner = command.slice(i + 1, end);
    if (SHELL_DASH_C.test(out)) {
      out += `;${maskQuotedText(inner)};`;
    } else if (char === '"') {
      let masked = '';
      let last = 0;
      for (const match of inner.matchAll(SUBSTITUTION)) {
        masked += blank(inner.slice(last, match.index)) + match[0];
        last = match.index + match[0].length;
      }
      out += `_${masked}${blank(inner.slice(last))}_`;
    } else {
      out += `_${blank(inner)}_`;
    }
    i = end + 1;
  }
  return out;
};

/**
 * `lh` / `lobe` / `lobehub` in command position: first, or after `;` `&&`
 * `||` `|`, a newline, a subshell, a brace group or a command substitution, a
 * shell keyword or an exec wrapper (`xargs`, `timeout 60`, …), optionally
 * behind `VAR=value` prefixes. Quotes are not boundaries: by the time this
 * runs, quoted text has been masked out (see `maskQuotedText`).
 */
const CLI_IN_COMMAND_POSITION =
  /(?:^|[\n;&|(`{]|\b(?:do|then|else|if|elif|while|until|command|exec|xargs|time|timeout[\t ]+\S+|nohup|env)\b)[\t ]*(?:[A-Za-z_]\w*=\S*[\t ]+)*(?:lh|lobe|lobehub)(?=[\s;&|)`]|$)/;

/**
 * Whether a command line runs the LobeHub CLI anywhere, not only first:
 * `which lh; lh --help`, `echo "== vault =="; lh vault list`,
 * `bash -lc 'lh whoami'`. The CLI named as data — `echo "lh"`, `which lh`,
 * `grep lh notes.txt`, `ls -lh` — does not count.
 */
export const runsCliInCommandPosition = (command: string): boolean =>
  CLI_IN_COMMAND_POSITION.test(maskQuotedText(command));
