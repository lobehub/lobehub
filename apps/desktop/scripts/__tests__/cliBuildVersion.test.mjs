import { describe, expect, it } from 'vitest';

import { resolveCliBuildVersion } from '../cliBuildVersion.mjs';

const fakeGit = ({ local = '', shallow = false, afterFetch, fail = false } = {}) => {
  const calls = [];
  const git = (args) => {
    calls.push(args[0]);
    if (fail) throw new Error('not a git repository');
    if (args[0] === 'rev-parse') return shallow ? 'true\n' : 'false\n';
    if (args[0] === 'fetch') {
      local = afterFetch ?? '';
      return '';
    }
    return local;
  };
  git.calls = calls;
  return git;
};

describe('resolveCliBuildVersion', () => {
  it('uses the newest release tag the checkout contains instead of the stale baseline', () => {
    const git = fakeGit({
      local: 'cli-release/v0.0.99\ncli-release/v0.0.451\ncli-release/v0.0.100\n',
    });
    expect(resolveCliBuildVersion({ git, pkgVersion: '0.0.78' })).toBe('0.0.451');
  });

  it('deepens a shallow checkout and only counts tags merged into HEAD', () => {
    // After the fetch, `tag --merged HEAD` excludes newer releases on origin
    // whose code this source does not contain.
    const git = fakeGit({
      shallow: true,
      afterFetch: 'cli-release/v0.0.99\ncli-release/v0.0.440\n',
    });
    expect(resolveCliBuildVersion({ git, pkgVersion: '0.0.78' })).toBe('0.0.440');
    expect(git.calls).toEqual(['tag', 'rev-parse', 'fetch', 'tag']);
  });

  it('does not fetch when a full checkout simply has no release tags', () => {
    const git = fakeGit();
    expect(resolveCliBuildVersion({ git, pkgVersion: '0.0.78' })).toBe('0.0.78');
    expect(git.calls).toEqual(['tag', 'rev-parse']);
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
