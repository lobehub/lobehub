import { describe, expect, it } from 'vitest';

import { scriptInput } from './script';

describe('scriptInput', () => {
  it('sends one line even when the script contains tabs, quotes and multiple commands', () => {
    expect(scriptInput('/bin/bash', 'shell', "echo 'a'\r\n\tprintf '\\n'")).toBe(
      "bash -c $'echo \\'a\\'\\n\\tprintf \\'\\\\n\\''\r",
    );
  });

  it('respects the requested interpreter and never interpolates a language tag', () => {
    expect(scriptInput('/bin/zsh', 'sh', 'pwd')).toBe("sh -c $'pwd'\r");
    expect(scriptInput('/bin/bash', 'bash; echo', 'pwd')).toBeUndefined();
    expect(scriptInput('powershell.exe', 'bash', 'pwd')).toBeUndefined();
  });

  it.each(['', ' \t', 'ls\rwhoami', 'echo \u001B', 'echo \u202E'])(
    'rejects unsafe or empty input %j',
    (script) => {
      expect(scriptInput('/bin/bash', 'shell', script)).toBeUndefined();
    },
  );
});
