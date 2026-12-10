import { describe, expect, it } from 'vitest';

import { resolveCliBuildVersion } from '../cliBuildVersion.mjs';

const fakeGit =
  ({ local = '', remote = '', fail = false } = {}) =>
  (args) => {
    if (fail) throw new Error('not a git repository');
    return args[0] === 'tag' ? local : remote;
  };

describe('resolveCliBuildVersion', () => {
  it('uses the newest release tag the checkout contains instead of the stale baseline', () => {
    const git = fakeGit({
      local: 'cli-release/v0.0.99\ncli-release/v0.0.451\ncli-release/v0.0.100\n',
    });
    expect(resolveCliBuildVersion({ git, pkgVersion: '0.0.78' })).toBe('0.0.451');
  });

  it('asks the remote when a shallow checkout has no tags', () => {
    const git = fakeGit({
      remote:
        'aaa\trefs/tags/cli-release/v0.0.98\nbbb\trefs/tags/cli-release/v0.0.452\nccc\trefs/tags/cli-release/v0.0.99\n',
    });
    expect(resolveCliBuildVersion({ git, pkgVersion: '0.0.78' })).toBe('0.0.452');
  });

  it('keeps a baseline set above every release (a planned minor/major)', () => {
    const git = fakeGit({ local: 'cli-release/v0.0.451\n' });
    expect(resolveCliBuildVersion({ git, pkgVersion: '0.1.0' })).toBe('0.1.0');
  });

  it('falls back to the baseline without git', () => {
    expect(resolveCliBuildVersion({ git: fakeGit({ fail: true }), pkgVersion: '0.0.78' })).toBe(
      '0.0.78',
    );
  });
});
