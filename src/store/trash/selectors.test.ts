import { describe, expect, it } from 'vitest';

import type { TrashListData, TrashState } from './initialState';
import { initialState } from './initialState';
import { trashCountKey, trashListKey } from './projection';
import { trashSelectors } from './selectors';

const state = (patch: Partial<TrashState> = {}): TrashState => ({ ...initialState, ...patch });

const emptyPage = (items: unknown[] = []) => ({ items }) as unknown as TrashListData;

describe('trashSelectors', () => {
  describe('activeProjectId', () => {
    it('returns the selection made in the same scope', () => {
      const s = state({ projectSelection: { projectId: 'p1', scope: 'u1:w1' } });
      expect(trashSelectors.activeProjectId('u1:w1')(s)).toBe('p1');
    });

    it('keeps an explicit "no project" selection as null', () => {
      const s = state({ projectSelection: { projectId: null, scope: 'u1:w1' } });
      expect(trashSelectors.activeProjectId('u1:w1')(s)).toBeNull();
    });

    it('ignores a selection made in another scope', () => {
      const s = state({ projectSelection: { projectId: 'p1', scope: 'u1:w1' } });
      expect(trashSelectors.activeProjectId('u1:w2')(s)).toBeUndefined();
    });

    it('is undefined when nothing is selected', () => {
      expect(trashSelectors.activeProjectId('u1:w1')(state())).toBeUndefined();
    });
  });

  describe('activeVisibility', () => {
    it('is undefined in a personal bin even when a side was stored', () => {
      expect(trashSelectors.activeVisibility(false)(state({ activeVisibility: 'private' }))).toBe(
        undefined,
      );
    });

    it('defaults a workspace bin to the public side', () => {
      expect(trashSelectors.activeVisibility(true)(state())).toBe('public');
    });

    it('returns the stored side in a workspace bin', () => {
      expect(trashSelectors.activeVisibility(true)(state({ activeVisibility: 'private' }))).toBe(
        'private',
      );
    });
  });

  describe('countByType / totalCount', () => {
    const filter = { projectId: 'p1', visibility: 'public' as const };
    const loaded = state({
      trashCountMap: { [trashCountKey(filter)]: { agent: 2, topic: 3 } },
    });

    it('reads the counts stored under the filter key', () => {
      expect(trashSelectors.countByType(filter)(loaded)).toEqual({ agent: 2, topic: 3 });
    });

    it('is undefined before the counts load, and totals 0', () => {
      expect(trashSelectors.countByType(filter)(state())).toBeUndefined();
      expect(trashSelectors.totalCount(filter)(state())).toBe(0);
    });

    it('sums every type, skipping undefined entries', () => {
      expect(trashSelectors.totalCount(filter)(loaded)).toBe(5);
      const sparse = state({
        trashCountMap: { [trashCountKey()]: { agent: undefined, topic: 4 } },
      });
      expect(trashSelectors.totalCount()(sparse)).toBe(4);
    });

    it('does not mix counts of another side or project', () => {
      expect(trashSelectors.totalCount({ projectId: 'p1', visibility: 'private' })(loaded)).toBe(0);
      expect(trashSelectors.totalCount({ visibility: 'public' })(loaded)).toBe(0);
    });
  });

  describe('filterCount', () => {
    const counts = { agent: 2, topic: 3 };
    const loaded = state({ trashCountMap: { [trashCountKey({ projectId: 'p1' })]: counts } });

    it('is undefined before the counts load', () => {
      expect(trashSelectors.filterCount({ projectId: 'p1' })(state())).toBeUndefined();
    });

    it('sums all types without a resource type', () => {
      expect(trashSelectors.filterCount({ projectId: 'p1' })(loaded)).toBe(5);
    });

    it('counts only the selected resource type', () => {
      expect(trashSelectors.filterCount({ projectId: 'p1', resourceType: 'agent' })(loaded)).toBe(
        2,
      );
    });

    it('is 0 for a type missing from loaded counts', () => {
      expect(trashSelectors.filterCount({ projectId: 'p1', resourceType: 'message' })(loaded)).toBe(
        0,
      );
    });
  });

  describe('isEmpty', () => {
    it('is false before the first fetch', () => {
      expect(trashSelectors.isEmpty({})(state())).toBe(false);
    });

    it('is true only for a loaded empty list', () => {
      const s = state({ trashListMap: { [trashListKey({})]: emptyPage() } });
      expect(trashSelectors.isEmpty({})(s)).toBe(true);
    });

    it('is false for a loaded list with rows', () => {
      const s = state({ trashListMap: { [trashListKey({})]: emptyPage([{ id: 'a' }]) } });
      expect(trashSelectors.isEmpty({})(s)).toBe(false);
    });

    it('looks only at its own view', () => {
      const s = state({ trashListMap: { [trashListKey({ resourceType: 'agent' })]: emptyPage() } });
      expect(trashSelectors.isEmpty({})(s)).toBe(false);
    });
  });

  describe('isLoading', () => {
    it('reflects whether the id has an in-flight restore or purge', () => {
      const s = state({ loadingIds: ['a'] });
      expect(trashSelectors.isLoading('a')(s)).toBe(true);
      expect(trashSelectors.isLoading('b')(s)).toBe(false);
    });
  });
});
