import { describe, expect, it } from 'vitest';

import { resolveHomeWorkingDirectoryState } from './resolveHomeWorkingDirectoryState';

describe('resolveHomeWorkingDirectoryState', () => {
  it('shows an interactive picker when workingDirectory is active and user can configure', () => {
    expect(
      resolveHomeWorkingDirectoryState({
        canConfigureResource: true,
        surfaces: ['workingDirectory'],
      }),
    ).toBe('interactive');
  });

  it('hides the picker when resolved surfaces do not include workingDirectory', () => {
    expect(
      resolveHomeWorkingDirectoryState({
        canConfigureResource: true,
        surfaces: ['sandbox'],
      }),
    ).toBe('hidden');

    expect(
      resolveHomeWorkingDirectoryState({
        canConfigureResource: true,
        surfaces: [],
      }),
    ).toBe('hidden');
  });

  it('hides the picker when a project directory is already staged', () => {
    expect(
      resolveHomeWorkingDirectoryState({
        canConfigureResource: true,
        stagedDirectoryId: 'project-dir-1',
        surfaces: ['workingDirectory'],
      }),
    ).toBe('hidden');
  });

  it('falls back to readonly when user lacks edit access on the shared agent', () => {
    expect(
      resolveHomeWorkingDirectoryState({
        canConfigureResource: false,
        surfaces: ['workingDirectory'],
      }),
    ).toBe('readonly');
  });
});
