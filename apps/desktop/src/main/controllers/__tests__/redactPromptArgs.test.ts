import { describe, expect, it } from 'vitest';

import { redactPromptArgs } from '../redactPromptArgs';

describe('redactPromptArgs', () => {
  it("hides Codex's appended developer instructions, whichever flag form carries them", () => {
    expect(
      redactPromptArgs(
        ['-c', 'developer_instructions="secret"', '--config=developer_instructions="secret"'],
        'codex',
      ),
    ).toEqual([
      '-c',
      'developer_instructions=[REDACTED]',
      '--config=developer_instructions=[REDACTED]',
    ]);
  });

  it('keeps other config overrides readable', () => {
    expect(redactPromptArgs(['-c', 'model="gpt-5"'], 'codex')).toEqual(['-c', 'model="gpt-5"']);
  });
});
