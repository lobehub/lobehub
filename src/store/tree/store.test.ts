import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useFileStore } from '@/store/file';

import { useTreeStore } from './store';

const row = (id: string) =>
  ({
    createdAt: new Date(0),
    fileType: 'custom/document',
    id,
    name: id,
    size: 0,
    sourceType: 'document',
    updatedAt: new Date(0),
  }) as any;

describe('sidebar tree following the explorer list', () => {
  const reconcile = vi.fn();

  beforeEach(() => {
    reconcile.mockReset();
    useTreeStore.setState({ knowledgeBaseId: 'kb-1', reconcile } as any);
    useFileStore.setState({
      queryParams: undefined,
      resourceList: [],
      resourceListEntry: undefined,
    } as any);
    reconcile.mockReset();
  });

  it('takes a whole folder as its contents', () => {
    useFileStore.setState({
      queryParams: { libraryId: 'kb-1', parentId: null },
      resourceList: [row('a'), row('b')],
    } as any);

    expect(reconcile).toHaveBeenCalledWith(
      '',
      [expect.objectContaining({ id: 'a' }), expect.objectContaining({ id: 'b' })],
      { confirmed: true },
    );
  });

  it('takes an answered empty list as an empty folder', () => {
    useFileStore.setState({
      queryParams: { libraryId: 'kb-1', parentId: null },
      resourceList: [],
      resourceListEntry: { items: [] },
    } as any);

    expect(reconcile).toHaveBeenCalledWith('', [], { confirmed: true });
  });

  // Regression: picking a filter drops the painted rows first, and the sidebar
  // took that moment for an empty folder.
  it('ignores rows dropped while the next query loads', () => {
    useFileStore.setState({
      queryParams: { libraryId: 'kb-1', parentId: null },
      resourceList: [row('a')],
      resourceListEntry: { items: [row('a')] },
    } as any);
    reconcile.mockReset();

    useFileStore.getState().clearCurrentQueryResources();

    expect(useFileStore.getState().resourceList).toEqual([]);
    expect(reconcile).not.toHaveBeenCalled();
  });

  // Regression: filtering the list by creator emptied the sidebar tree of every
  // other row, and persisted it that way.
  it.each([
    ['a search', { q: 'a' }],
    ['an agent filter', { creatorAgentId: 'agent-1' }],
    ['the "no agent" filter', { creatorAgentId: null }],
    ['a member filter', { creatorUserId: 'user-1' }],
  ])('ignores a list narrowed by %s', (_name, narrowing) => {
    useFileStore.setState({
      queryParams: { libraryId: 'kb-1', parentId: null, ...narrowing },
      resourceList: [row('a')],
    } as any);

    expect(reconcile).not.toHaveBeenCalled();
  });
});
