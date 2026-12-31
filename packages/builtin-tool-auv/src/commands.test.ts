import { describe, expect, it, vi } from 'vitest';

import { withAuvCommandHint } from './commands';

const stderr = 'error: unknown invoke command input.type; use `auv invoke --help`';

/** Rows as `auv invoke --help` prints them. */
const help = [
  'Examples:',
  '  auv invoke screen.findText --help',
  '',
  'Commands:',
  '                       macOS    Linux    Windows',
  '  display.list         yes      yes      yes      List connected displays.',
  '  application.activate yes      no       yes      Bring a target app to the foreground.',
  '  input.typeText       yes      partial  partial  Type text into the active control.',
  '  overlay.outline      yes      no       no       Present one configurable outline layer.',
  '  help                                            Print help for invoke or one command',
].join('\n');
const runHelp = () =>
  vi.fn(async () => ({
    content: JSON.stringify({ argv: ['invoke', '--help'], exitCode: 0, output: help }),
    success: true,
  }));

describe('withAuvCommandHint', () => {
  it("lists the device's own commands, the guessed group first", async () => {
    const content = JSON.stringify({ argv: ['invoke', 'input.type'], exitCode: 2, stderr });
    const result = await withAuvCommandHint(
      { content, error: { message: stderr }, success: false },
      runHelp(),
    );

    expect(result.content.startsWith(content)).toBe(true);
    expect(result.content).toContain(
      'input.type does not exist, so nothing was done. The commands on this device are: input.typeText, display.list, application.activate.',
    );
  });

  it('reads the failure from the error alone, as `lh connect` reports it', async () => {
    const result = await withAuvCommandHint(
      { content: '', error: stderr, success: false },
      runHelp(),
    );

    expect(result.content).toMatch(/^input\.type does not exist/);
  });

  it('says how to type on Windows when a keyboard command named a target', async () => {
    const read = runHelp();
    const message =
      'PerformKeyboardInputs failed: Windows targeted keyboard input is not supported by this driver';
    const content = JSON.stringify({
      argv: ['invoke', 'input.pressKeys', 'ctrl', 'f', '--target', 'window:1182856'],
      exitCode: 1,
      output: { error: { message } },
    });

    const result = await withAuvCommandHint({ content, success: false }, read);
    expect(result.content.startsWith(content)).toBe(true);
    expect(result.content).toContain('Nothing was typed.');
    expect(result.content).toContain('application.activate');
    expect(result.content).toContain('without --target and --input-policy');

    const fromError = await withAuvCommandHint(
      { content: '', error: message, success: false },
      read,
    );
    expect(fromError.content).toMatch(/^Nothing was typed\./);
    expect(read).not.toHaveBeenCalled();
  });

  it('leaves successes and other failures alone, without asking for the help', async () => {
    const read = runHelp();
    const ok = { content: stderr, success: true };
    const failed = { content: 'target not found', success: false };

    expect(await withAuvCommandHint(ok, read)).toBe(ok);
    expect(await withAuvCommandHint(failed, read)).toBe(failed);
    expect(read).not.toHaveBeenCalled();
  });

  it('keeps the plain failure when the help cannot be read', async () => {
    const failed = { content: stderr, success: false };

    expect(
      await withAuvCommandHint(failed, async () => {
        throw new Error('offline');
      }),
    ).toBe(failed);
    expect(await withAuvCommandHint(failed, async () => ({ content: '', success: false }))).toBe(
      failed,
    );
  });
});
