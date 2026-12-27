import { describe, expect, it } from 'vitest';

import { AUV_COMMANDS, withAuvCommandHint } from './commands';
import { AuvManifest } from './manifest';

const stderr = 'error: unknown invoke command input.type; use `auv invoke --help`';

describe('withAuvCommandHint', () => {
  it("lists the guessed command's group first when the command does not exist", () => {
    const content = JSON.stringify({ argv: ['invoke', 'input.type'], exitCode: 2, stderr });
    const result = withAuvCommandHint({ content, error: { message: stderr }, success: false });

    expect(result.content.startsWith(content)).toBe(true);
    expect(result.content).toContain('input.type does not exist, so nothing was done.');
    expect(result.content).toContain('input.* commands: input.focusText, input.typeText,');
    expect(result.content).toContain('Others: display.list,');
  });

  it('reads the failure from the error alone, as `lh connect` reports it', () => {
    const result = withAuvCommandHint({
      content: '',
      error: 'unknown invoke command mouse.click; use `auv invoke --help`',
      success: false,
    });

    expect(result.content).toContain('mouse.click does not exist');
    expect(result.content).toContain('Commands: display.list,');
  });

  it('leaves successes and other failures alone', () => {
    const ok = { content: stderr, success: true };
    const failed = { content: 'target not found', success: false };

    expect(withAuvCommandHint(ok)).toBe(ok);
    expect(withAuvCommandHint(failed)).toBe(failed);
  });
});

it('names every command in the tool description', () => {
  for (const command of AUV_COMMANDS) {
    expect(AuvManifest.api[0].description).toContain(command);
  }
});
