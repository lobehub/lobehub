import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { prepareHelperLog } from '../spawnHelper';

describe('prepareHelperLog', () => {
  it('keeps the helper log in the logs folder, starting a new one once it is over the limit', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'helper-log-'));
    const logFile = prepareHelperLog(path.join(dir, 'Logs'), 10);
    expect(logFile).toBe(path.join(dir, 'Logs', 'stream-helper.log'));

    writeFileSync(logFile, 'small');
    expect(prepareHelperLog(path.join(dir, 'Logs'), 10)).toBe(logFile);
    expect(readFileSync(logFile, 'utf8')).toBe('small');

    writeFileSync(logFile, 'more than ten bytes');
    prepareHelperLog(path.join(dir, 'Logs'), 10);
    expect(readFileSync(`${logFile}.1`, 'utf8')).toBe('more than ten bytes');
    expect(() => statSync(logFile)).toThrow();
  });
});
