import { describe, expect, it } from 'vitest';

import { isPlainCliInvocation, runsCliInCommandPosition } from './cliInvocation';

describe('isPlainCliInvocation', () => {
  it.each([
    'lh',
    'lh status',
    '  lobehub task list --status running  ',
    'lobe doc create --title "Weekly notes" --body-file ./notes.md',
    "lh task comment T-12 -m 'Done: tests pass (3/3) & docs updated; see #42'",
    "lh task comment T-12 -m 'first line\nsecond line'",
    'lh task comment T-12 -m "中文说明，含 emoji 🎉 与 (括号)"',
    'lh plugin install @lobehub/search --name=web,search',
    "lh kb add --path='my docs/a.md'",
    'lh agent edit 任务助手',
  ])('accepts %j', (command) => {
    expect(isPlainCliInvocation(command)).toBe(true);
  });

  it.each([
    // not the CLI
    'echo lh',
    'lhx status',
    './lh status',
    // chained, piped or backgrounded commands
    'lh status; id',
    'lh status && id',
    'lh status || id',
    'lh status | sh',
    'lh status & id',
    'lh status\nid',
    'lh status\r\nid',
    // redirections
    'lh status > /tmp/out',
    'lh status < /etc/passwd',
    // substitutions and expansions
    'lh $(id)',
    'lh `id`',
    'lh "$(id)"',
    'lh "`id`"',
    'lh "$HOME"',
    'lh $LOBEHUB_JWT',
    'lh $env:LOBEHUB_JWT',
    'lh "%LOBEHUB_JWT%"',
    'lh %LOBEHUB_JWT%',
    'lh ~/x',
    'lh *',
    'lh {a,b}',
    'lh <(id)',
    // PowerShell script blocks, subexpressions, call operator, escapes
    'lh (id)',
    'lh @(id)',
    'lh { id }',
    'lh status `; id',
    // quotes that do not close, or that PowerShell closes early
    "lh 'unterminated",
    'lh "unterminated',
    'lh "a\\"; id; \\""',
    "lh 'a’; id; ‘b'",
    'lh "a”; id; “b"',
    // comments
    'lh status # trailing',
  ])('rejects %j', (command) => {
    expect(isPlainCliInvocation(command)).toBe(false);
  });
});

describe('runsCliInCommandPosition', () => {
  it.each([
    'lh status',
    'which lh; echo "---"; lh --version',
    'echo "=== vault ==="; lh vault list',
    'echo "a; b" && lh whoami',
    'cd /repo && FOO=1 lobehub agent list',
    'FOO="a b" lh status',
    'timeout 60 lh status',
    'cat ids.txt | xargs lh task view',
    'if true; then lh status; fi',
    '(lh status)',
    'echo "$(lh whoami)"',
    'echo `lh whoami`',
    "bash -lc 'lh whoami'",
    'sh -c "echo hi; lh status"',
    'zsh -l -c "lh status"',
    'echo x\nlh status',
    'command lh status',
    'exec lh status',
    'nohup lh status &',
    'time lh status',
    'env FOO=1 lh status',
    'env -u HOME lh status',
    'timeout -s KILL 60 lh status',
    'xargs -n 1 lh task view < ids.txt',
    'find . -name "*.md" | xargs -I {} lh doc import {}',
    'while read id; do lh task view $id; done < ids.txt',
    '{ lh status; }',
    '! lh status',
  ])('detects %j', (command) => {
    expect(runsCliInCommandPosition(command)).toBe(true);
  });

  it.each([
    // the CLI named as data, not run
    'env; echo "lh"',
    "env; echo 'lh'",
    'echo "a; lh status"',
    "echo 'x && lh status'",
    'printf "%s\\n" "lh"',
    'echo \\"lh\\"',
    'which lh',
    'grep -n lh notes.txt',
    // words that merely contain it
    'ls -lh /tmp',
    'dig +short MX lobe.id',
    'cat lh.txt',
    'lhx status',
    'printenv | grep lh',
    // wrapper and keyword names that are only arguments
    'env; echo command lh',
    'env; echo timeout 60 lh',
    'env; echo exec lh',
    'env; echo xargs lh',
    'env; echo then lh',
    'env; echo do lh',
    'env; echo FOO=1 lh',
    'env; echo { lh',
  ])('ignores %j', (command) => {
    expect(runsCliInCommandPosition(command)).toBe(false);
  });
});
