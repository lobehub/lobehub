import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { CustomEmoji } from '@/services/customEmoji';

import { useCustomEmoji } from './useCustomEmoji';

const resolve = vi.hoisted(() => vi.fn<(ids: string[]) => Promise<CustomEmoji[]>>());
vi.mock('@/business/client/services/customEmoji', () => ({ resolveCustomEmojis: resolve }));

let serial = 0;
/** A fresh id per case: the store keeps what an earlier case resolved. */
const nextId = () => `emj_${String(++serial).padStart(12, '0')}`;
const emoji = (id: string, url = `https://cdn.test/${id}`) => ({ id, name: 'fanli', url });

beforeEach(() => {
  resolve.mockReset();
});

describe('useCustomEmoji', () => {
  it('has no image until the emoji is read', async () => {
    const id = nextId();
    resolve.mockResolvedValue([emoji(id)]);
    const { result } = renderHook(() => useCustomEmoji(id));

    expect(result.current.image).toBeUndefined();
    await waitFor(() => expect(result.current.image).toBe(`https://cdn.test/${id}`));
    expect(result.current.name).toBe('fanli');
  });

  it('asks for nothing while the token has no id, and shows no image for an unknown id', async () => {
    const id = nextId();
    resolve.mockResolvedValue([]);
    renderHook(() => useCustomEmoji(undefined));
    const { result } = renderHook(() => useCustomEmoji(id));

    await waitFor(() => expect(resolve).toHaveBeenCalledExactlyOnceWith([id]));
    expect(result.current.image).toBeUndefined();
  });

  it('asks again once when the signed URL stopped loading, then gives the image up', async () => {
    const id = nextId();
    resolve
      .mockResolvedValueOnce([emoji(id, 'https://cdn.test/expired')])
      .mockResolvedValueOnce([emoji(id, 'https://cdn.test/fresh')]);
    const { result } = renderHook(() => useCustomEmoji(id));
    await waitFor(() => expect(result.current.image).toBe('https://cdn.test/expired'));

    act(() => result.current.onError());
    await waitFor(() => expect(result.current.image).toBe('https://cdn.test/fresh'));

    act(() => result.current.onError());
    expect(result.current.image).toBeUndefined();
    expect(resolve).toHaveBeenCalledTimes(2);
  });

  it('gives the image up when asking again brings the same URL', async () => {
    const id = nextId();
    resolve.mockResolvedValue([emoji(id)]);
    const { result } = renderHook(() => useCustomEmoji(id));
    await waitFor(() => expect(result.current.image).toBeDefined());

    act(() => result.current.onError());
    await waitFor(() => expect(result.current.image).toBeUndefined());
    expect(resolve).toHaveBeenCalledTimes(2);
  });

  it('reads all emojis of one view in a single request', async () => {
    const [a, b] = [nextId(), nextId()];
    resolve.mockImplementation(async (ids) => ids.map((id) => emoji(id)));
    const { result } = renderHook(() => [useCustomEmoji(a), useCustomEmoji(b), useCustomEmoji(a)]);

    await waitFor(() => expect(result.current.every(({ image }) => image)).toBe(true));
    expect(resolve).toHaveBeenCalledExactlyOnceWith([a, b]);
  });
});
