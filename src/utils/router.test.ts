import { render, waitFor } from '@testing-library/react';
import { createElement, type ReactElement } from 'react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it, vi } from 'vitest';

import BrandTextLoading from '@/components/Loading/BrandTextLoading';
import type * as ChunkErrorModule from '@/utils/chunkError';
import { ChunkLoadError } from '@/utils/chunkError';

import { dynamicElement, dynamicLayout, ErrorBoundary } from './router';

const { notifyChunkError } = vi.hoisted(() => ({ notifyChunkError: vi.fn() }));

vi.mock('@/utils/chunkError', async (importOriginal) => ({
  ...(await importOriginal<typeof ChunkErrorModule>()),
  notifyChunkError,
}));

// The generic error screen is not under test; the route only needs a boundary.
vi.mock('@/components/Error', () => ({ default: () => null }));

const neverResolves = () => new Promise<{ default: () => null }>(() => {});

const readFallback = (element: ReactElement) =>
  (element as ReactElement<{ fallback: ReactElement }>).props.fallback;

describe('dynamic route helpers', () => {
  it.each([
    ['dynamicLayout', dynamicLayout],
    ['dynamicElement', dynamicElement],
  ])('%s falls back to the brand loading when no fallback is provided', (_, createRouteElement) => {
    expect(readFallback(createRouteElement(neverResolves, 'Test')).type).toBe(BrandTextLoading);
  });

  it.each([
    ['dynamicLayout', dynamicLayout],
    ['dynamicElement', dynamicElement],
  ])('%s suspends on the provided fallback instead', (_, createRouteElement) => {
    const fallback = createElement('div');

    expect(readFallback(createRouteElement(neverResolves, 'Test', { fallback }))).toBe(fallback);
  });

  it('hands a lazy route whose import resolved to nothing to the chunk recovery', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const router = createMemoryRouter([
      {
        element: dynamicElement(async () => undefined as any, 'Broken'),
        errorElement: createElement(ErrorBoundary),
        path: '/',
      },
    ]);

    render(createElement(RouterProvider, { router }));

    await waitFor(() => expect(notifyChunkError).toHaveBeenCalled());
    // React renders the error boundary more than once for one failure. Every
    // pass hands over the same error, so `notifyChunkError` acts on it once.
    const [error] = notifyChunkError.mock.calls[0];
    expect(error).toBeInstanceOf(ChunkLoadError);
    expect(notifyChunkError.mock.calls.every(([e]) => e === error)).toBe(true);
  });
});
