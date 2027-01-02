import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useHasFollowUpBelow, useIsTurnHandingOff } from './useTurnFollowUp';

const state = vi.hoisted(() => ({
  handingOff: false,
  pending: [] as unknown[],
  steerBelow: false,
}));

vi.mock('@/store/chat', () => ({
  useChatStore: (selector: (s: unknown) => unknown) => selector({}),
}));
vi.mock('@/store/chat/selectors', () => ({
  operationSelectors: { isSteerHandoffPending: () => () => state.handingOff },
}));
vi.mock('../../../hooks/useQueueView', () => ({
  useQueueView: () => ({ pending: state.pending, tray: [] }),
}));
vi.mock('../../../store', () => ({
  contextSelectors: { context: () => ({}) },
  dataSelectors: { hasOnlySteersBelow: () => () => state.steerBelow },
  useConversationStore: (selector: (s: unknown) => unknown) => selector({}),
}));

const read = (hook: typeof useHasFollowUpBelow, isLatestItem?: boolean) =>
  renderHook(() => hook('row', isLatestItem)).result.current;

beforeEach(() => {
  Object.assign(state, { handingOff: false, pending: [], steerBelow: false });
});

describe('useHasFollowUpBelow', () => {
  it('sees one still on its way only below the last turn', () => {
    state.pending = [{}];
    expect(read(useHasFollowUpBelow, true)).toBe(true);
    expect(read(useHasFollowUpBelow, false)).toBe(false);
  });

  it('sees one the agent has read', () => {
    expect(read(useHasFollowUpBelow, false)).toBe(false);
    state.steerBelow = true;
    expect(read(useHasFollowUpBelow, false)).toBe(true);
  });
});

describe('useIsTurnHandingOff', () => {
  it('holds for the turn being stopped, before and after its follow-up shows below it', () => {
    state.handingOff = true;
    expect(read(useIsTurnHandingOff, true)).toBe(true);
    expect(read(useIsTurnHandingOff, false)).toBe(false);
    state.steerBelow = true;
    expect(read(useIsTurnHandingOff, false)).toBe(true);
  });

  it('does not hold without a handoff', () => {
    state.steerBelow = true;
    expect(read(useIsTurnHandingOff, true)).toBe(false);
  });
});
