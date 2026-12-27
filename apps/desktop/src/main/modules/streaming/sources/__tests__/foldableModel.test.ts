import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { readFoldableModel } from '../foldableModel';

vi.mock('node:child_process', () => ({ execFile: vi.fn() }));
vi.mock('node:fs/promises', () => ({ readFile: vi.fn() }));

const answerXcodeSelect = (answer: Error | string) =>
  vi.mocked(execFile).mockImplementation(((
    _file: string,
    _args: string[],
    done: (error: Error | null, result?: { stdout: string }) => void,
  ) => {
    if (answer instanceof Error) done(answer);
    else done(null, { stdout: answer });
  }) as never);

describe('readFoldableModel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('reads the model of the selected Xcode', async () => {
    const model = Buffer.from('usdz');
    answerXcodeSelect('/Applications/Xcode-beta.app/Contents/Developer\n');
    vi.mocked(readFile).mockResolvedValue(model);

    await expect(readFoldableModel()).resolves.toBe(model);
    expect(vi.mocked(readFile).mock.calls[0][0]).toMatch(
      /^\/Applications\/Xcode-beta\.app\/Contents\/SharedFrameworks\/DeviceKit\.framework\/.+\/V68\.usdz$/,
    );
  });

  it('has none without Xcode, or with one that lacks the model', async () => {
    answerXcodeSelect(new Error('xcode-select: error: no developer tools were found'));
    await expect(readFoldableModel()).resolves.toBeUndefined();

    answerXcodeSelect('/Library/Developer/CommandLineTools\n');
    vi.mocked(readFile).mockRejectedValue(new Error('ENOENT'));
    await expect(readFoldableModel()).resolves.toBeUndefined();
  });
});
