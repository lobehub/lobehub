/**
 * @vitest-environment happy-dom
 */
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let scope = 'user-1:personal';
vi.mock('@/libs/swr/useCacheScope', () => ({ getCacheScope: () => scope }));

/** A page load: every module starts over, localStorage stays. */
const loadPage = () => {
  vi.resetModules();
  return import('./stagedToolArguments');
};

beforeEach(() => {
  scope = 'user-1:personal';
  localStorage.clear();
});
afterEach(() => vi.restoreAllMocks());

describe('stagedToolArguments', () => {
  it('gives every card its edit back on the first render after a reload', async () => {
    const before = await loadPage();
    before.stageToolArguments('tool-a', { path: 'edited a' });
    before.stageToolArguments('tool-b', { path: 'edited b' });

    const { useStagedToolArguments } = await loadPage();
    const renders: unknown[] = [];
    renderHook(() => renders.push(useStagedToolArguments()));

    // Editors read their initial value once, and approve-all needs the edits of
    // cards that are not on screen.
    expect(renders[0]).toEqual({ 'tool-a': { path: 'edited a' }, 'tool-b': { path: 'edited b' } });
  });

  it('forgets an edit that was undone or decided', async () => {
    const before = await loadPage();
    before.stageToolArguments('tool-a', { path: 'edited' });
    before.stageToolArguments('tool-b', { path: 'edited' });
    const { result } = renderHook(() => before.useStagedToolArguments());

    act(() => before.stageToolArguments('tool-a', undefined));
    act(() => before.discardStagedToolArguments(['tool-b', 'never-edited']));

    expect(result.current).toEqual({});
    expect((await loadPage()).getStagedToolArguments()).toEqual({});
    expect(localStorage).toHaveLength(0);
  });

  it('never shows one account the edits of another', async () => {
    const { getStagedToolArguments, stageToolArguments } = await loadPage();
    stageToolArguments('tool-a', { path: 'edited' });

    scope = 'user-2:personal';
    expect(getStagedToolArguments()).toEqual({});

    scope = 'user-1:personal';
    expect(getStagedToolArguments()).toEqual({ 'tool-a': { path: 'edited' } });
  });

  it('keeps what another tab saved for other cards', async () => {
    const tab = await loadPage();
    tab.stageToolArguments('tool-a', { path: 'edited a' });
    const otherTab = await loadPage();
    otherTab.stageToolArguments('tool-b', { path: 'edited b' });
    tab.stageToolArguments('tool-a', { path: 'edited again' });

    expect((await loadPage()).getStagedToolArguments()).toEqual({
      'tool-a': { path: 'edited again' },
      'tool-b': { path: 'edited b' },
    });
  });

  it('keeps the newest 50 edits in storage', async () => {
    const { stageToolArguments } = await loadPage();
    const now = vi.spyOn(Date, 'now');
    for (let index = 0; index <= 50; index++) {
      now.mockReturnValue(index);
      stageToolArguments(`tool-${index}`, { index });
    }

    const stored = (await loadPage()).getStagedToolArguments();
    expect(Object.keys(stored)).toHaveLength(50);
    expect(stored['tool-0']).toBeUndefined();
    expect(stored['tool-50']).toEqual({ index: 50 });
  });

  it('still keeps the edit on the page when storage is broken or full', async () => {
    localStorage.setItem('lobechat:staged-tool-arguments:v1:user-1:personal', '{broken');
    const { getStagedToolArguments, stageToolArguments } = await loadPage();
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });

    stageToolArguments('tool-a', { path: 'edited' });

    expect(getStagedToolArguments()).toEqual({ 'tool-a': { path: 'edited' } });
  });
});
