import { renderHook } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { type ArtboardSource, ArtboardSourceContext, useArtboard } from './useArtboard';

const { feature, get, swr } = vi.hoisted(() => ({
  feature: { enabled: false },
  get: vi.fn(),
  swr: vi.fn(),
}));

vi.mock('@/libs/swr', () => ({ mutate: vi.fn(), useClientDataSWR: swr }));
vi.mock('@/services/artboard', () => ({ artboardService: { get } }));
vi.mock('../useArtboardFeature', () => ({ useArtboardFeature: () => feature }));

const lastRead = () => {
  const [key, read] = swr.mock.lastCall!;
  read();
  return key;
};

beforeEach(() => {
  vi.clearAllMocks();
  feature.enabled = false;
  swr.mockReturnValue({});
});

describe('useArtboard', () => {
  it('reads the viewer’s own board only with the feature on', () => {
    renderHook(() => useArtboard('art_1'));
    expect(swr.mock.lastCall![0]).toBeNull();

    feature.enabled = true;
    renderHook(() => useArtboard('art_1'));
    expect(lastRead()).toEqual(['artboard', 'art_1']);
    expect(get).toHaveBeenCalledWith('art_1');
  });

  it('reads through the source around it, under its own cache key and without the feature', () => {
    const source: ArtboardSource = { key: 'reply_1', read: vi.fn() };
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(ArtboardSourceContext, { value: source }, children);
    renderHook(() => useArtboard('art_1'), { wrapper });

    expect(lastRead()).toEqual(['artboard', 'art_1', 'reply_1']);
    expect(source.read).toHaveBeenCalledWith('art_1');
    expect(get).not.toHaveBeenCalled();
  });
});
