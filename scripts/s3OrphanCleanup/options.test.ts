import { describe, expect, it } from 'vitest';

import { parseS3OrphanCleanupOptions } from './options';

describe('parseS3OrphanCleanupOptions', () => {
  it('defaults to a dry run that skips objects younger than a day', () => {
    expect(parseS3OrphanCleanupOptions([])).toEqual({ apply: false, minAgeHours: 24 });
  });

  it('deletes only with explicit confirmation', () => {
    expect(() => parseS3OrphanCleanupOptions(['--apply'])).toThrow('--apply requires --yes');
    expect(() => parseS3OrphanCleanupOptions(['--yes'])).toThrow('--yes only confirms --apply');
    expect(parseS3OrphanCleanupOptions(['--apply', '--yes'])).toEqual({
      apply: true,
      minAgeHours: 24,
    });
  });

  it('reads the minimum object age', () => {
    expect(parseS3OrphanCleanupOptions(['--min-age-hours', '72'])).toEqual({
      apply: false,
      minAgeHours: 72,
    });
    expect(() => parseS3OrphanCleanupOptions(['--min-age-hours', '0'])).toThrow('at least 1');
    expect(() => parseS3OrphanCleanupOptions(['--min-age-hours'])).toThrow('at least 1');
  });

  it('rejects unknown arguments', () => {
    expect(() => parseS3OrphanCleanupOptions(['--force'])).toThrow('Unknown argument: --force');
  });
});
