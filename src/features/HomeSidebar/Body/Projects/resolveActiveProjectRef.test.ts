import { describe, expect, it } from 'vitest';

import { resolveActiveProjectRef } from './resolveActiveProjectRef';

describe('resolveActiveProjectRef', () => {
  it('reads the ref of a project page and its sub-pages', () => {
    expect(resolveActiveProjectRef('/project/lobehub')).toBe('lobehub');
    expect(resolveActiveProjectRef('/project/lobehub/tasks')).toBe('lobehub');
    expect(resolveActiveProjectRef('/project/a%20b')).toBe('a b');
  });

  it('ignores the project list and other pages', () => {
    expect(resolveActiveProjectRef('/projects')).toBeUndefined();
    expect(resolveActiveProjectRef('/agent/abc')).toBeUndefined();
    expect(resolveActiveProjectRef('/')).toBeUndefined();
  });
});
