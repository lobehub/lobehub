import { describe, expect, it, vi } from 'vitest';

import { notebookRuntime } from '../notebook';

vi.mock('@/database/models/document');
vi.mock('@/database/models/topicDocument');

describe('notebookRuntime', () => {
  it('should have correct identifier', () => {
    expect(notebookRuntime.identifier).toBe('lobe-notebook');
  });

  it('should throw if userId is missing', () => {
    const context = {
      serverDB: {} as any,
      toolManifestMap: {},
    };

    expect(() => notebookRuntime.factory(context)).toThrow(
      'userId and serverDB are required for Notebook execution',
    );
  });

  it('should throw if serverDB is missing', () => {
    const context = {
      toolManifestMap: {},
      userId: 'user-1',
    };

    expect(() => notebookRuntime.factory(context)).toThrow(
      'userId and serverDB are required for Notebook execution',
    );
  });
});
