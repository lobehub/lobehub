import { render, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type * as ChunkErrorModule from '@/utils/chunkError';
import { ChunkLoadError } from '@/utils/chunkError';
import { ErrorBoundary } from '@/utils/router';

import dynamic from './dynamic';

const { notifyChunkError } = vi.hoisted(() => ({ notifyChunkError: vi.fn() }));

vi.mock('@/utils/chunkError', async (importOriginal) => ({
  ...(await importOriginal<typeof ChunkErrorModule>()),
  notifyChunkError,
}));

// The generic error screen is not under test; the route only needs a boundary.
vi.mock('@/components/Error', () => ({ default: () => null }));

const renderRoute = (Component: React.ComponentType) =>
  render(
    <RouterProvider
      router={createMemoryRouter([
        { element: <Component />, errorElement: <ErrorBoundary />, path: '/' },
      ])}
    />,
  );

describe('dynamic', () => {
  afterEach(() => {
    notifyChunkError.mockClear();
  });

  it('renders the loaded component', async () => {
    const Loaded = dynamic(async () => ({ default: () => <div>loaded</div> }));

    renderRoute(Loaded);

    expect(await screen.findByText('loaded')).toBeInTheDocument();
    expect(notifyChunkError).not.toHaveBeenCalled();
  });

  it('hands an import that resolved to nothing to the chunk recovery', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const Broken = dynamic(async () => undefined as any);

    renderRoute(Broken);

    await waitFor(() => expect(notifyChunkError).toHaveBeenCalled());
    // React renders the error boundary more than once for one failure. Every
    // pass hands over the same error, so `notifyChunkError` acts on it once.
    const [error] = notifyChunkError.mock.calls[0];
    expect(error).toBeInstanceOf(ChunkLoadError);
    expect(notifyChunkError.mock.calls.every(([e]) => e === error)).toBe(true);
  });
});
