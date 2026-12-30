import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { DirectoryBrowser } from './DirectoryBrowser';
import type { DirectoryListing, DirectorySource } from './directorySource';

const sourceWith = (listing: Partial<DirectoryListing>): DirectorySource => ({
  createFolder: vi.fn(),
  editablePath: false,
  useListing: () => ({
    directory: { parentPath: null, path: '' },
    entries: [{ name: 'held', path: 'held' }],
    hasMore: false,
    isLoading: false,
    isLoadingMore: false,
    isRefreshing: false,
    loadMore: vi.fn(),
    refresh: vi.fn(),
    retry: vi.fn(),
    ...listing,
  }),
});

const renderBrowser = (source: DirectorySource) =>
  render(
    <DirectoryBrowser loading={false} source={source} onCancel={vi.fn()} onSelect={vi.fn()} />,
  );

describe('DirectoryBrowser', () => {
  it('should neither list nor allow using a folder whose listing failed', () => {
    // Folders came back but what classifies them did not: an environment
    // directory would read as a plain folder to browse into and use.
    renderBrowser(sourceWith({ error: new Error('instances unavailable') }));

    expect(screen.queryByText('held')).not.toBeInTheDocument();
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(screen.getByText('workingDirectory.useFolder').closest('button')).toBeDisabled();
  });

  it('should list the folders and allow using the folder once it loads', () => {
    renderBrowser(sourceWith({}));

    expect(screen.getByText('held')).toBeInTheDocument();
    expect(screen.getByText('workingDirectory.useFolder').closest('button')).not.toBeDisabled();
  });

  it('should keep what a pick carries along off the footer buttons row', () => {
    // Beside the buttons, an environment select pushed them onto a second line
    // in English, where the labels run longer.
    render(
      <DirectoryBrowser
        loading={false}
        pickExtra={<span>environment</span>}
        source={sourceWith({})}
        onCancel={vi.fn()}
        onSelect={vi.fn()}
      />,
    );

    const footer = screen.getByText('workingDirectory.newFolder').closest('button')!.parentElement!;
    expect(screen.getByText('environment')).toBeInTheDocument();
    expect(footer).not.toContainElement(screen.getByText('environment'));
  });

  it('should open the new-folder row from the footer', () => {
    renderBrowser(sourceWith({}));

    fireEvent.click(screen.getByText('workingDirectory.newFolder'));

    expect(screen.getByLabelText('workingDirectory.newFolderPlaceholder')).toBeInTheDocument();
  });

  describe('typing a path', () => {
    const useButton = () => screen.getByText('workingDirectory.useFolder').closest('button')!;
    const typePath = (path: string) =>
      fireEvent.change(screen.getByLabelText('workingDirectory.current'), {
        target: { value: path },
      });
    const renderDevice = (listing: Partial<DirectoryListing>) => {
      const onSelect = vi.fn();
      render(
        <DirectoryBrowser
          loading={false}
          source={{ ...sourceWith(listing), editablePath: true }}
          onCancel={vi.fn()}
          onSelect={onSelect}
        />,
      );
      return onSelect;
    };

    it('should use a typed path without opening it first', () => {
      const onSelect = renderDevice({ directory: { parentPath: '/', path: '/home' } });

      typePath(' /work/repo ');
      fireEvent.click(useButton());

      expect(onSelect).toHaveBeenCalledExactlyOnceWith('/work/repo');
    });

    it('should still take a typed path when the device cannot list its folders', () => {
      const onSelect = renderDevice({
        directory: undefined,
        entries: [],
        error: new Error('unsupported'),
      });
      expect(useButton()).toBeDisabled();

      typePath('/work/repo');
      fireEvent.click(useButton());

      expect(onSelect).toHaveBeenCalledExactlyOnceWith('/work/repo');
    });

    it('should not use an emptied path', () => {
      renderDevice({ directory: { parentPath: '/', path: '/home' } });

      typePath('  ');

      expect(useButton()).toBeDisabled();
    });
  });
});
