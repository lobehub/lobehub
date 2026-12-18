import { describe, expect, it } from 'vitest';

import {
  connectionFromPeerState,
  DISPLAY_SOURCE,
  fromSourceValue,
  isDesktopValue,
  pickInitialSource,
  type SimulatorEntry,
  toEndReason,
  toErrorCode,
  toSourceValue,
} from './viewerState';

const sim = (udid: string, state: SimulatorEntry['state']): SimulatorEntry => ({
  name: `iPhone ${udid}`,
  runtime: 'iOS 27.2',
  state,
  udid,
});

describe('source values', () => {
  it('round-trips the desktop, a Simulator and a window through the picker value', () => {
    for (const source of [
      { kind: 'display' as const },
      { kind: 'simulator' as const, udid: 'ABC-123' },
      { kind: 'window' as const, windowId: 42 },
    ]) {
      expect(fromSourceValue(toSourceValue(source))).toEqual(source);
    }
  });

  it('counts a window as the desktop for mouse input and the picker', () => {
    expect(isDesktopValue(toSourceValue({ kind: 'window', windowId: 42 }))).toBe(true);
    expect(isDesktopValue(DISPLAY_SOURCE)).toBe(true);
    expect(isDesktopValue('ABC-123')).toBe(false);
    expect(isDesktopValue(undefined)).toBe(false);
  });
});

describe('pickInitialSource', () => {
  it('prefers the Simulator the window was opened for, booted or not', () => {
    const simulators = [sim('A', 'booted'), sim('B', 'shutdown')];
    expect(pickInitialSource({ simulators }, 'B')).toBe('B');
  });

  it('falls back to the first booted Simulator', () => {
    const simulators = [sim('A', 'shutdown'), sim('B', 'booted'), sim('C', 'booted')];
    expect(pickInitialSource({ simulators }, 'gone')).toBe('B');
  });

  it('picks nothing, not the desktop, when no Simulator is booted', () => {
    expect(pickInitialSource({ simulators: [sim('A', 'shutdown')] })).toBeUndefined();
    expect(pickInitialSource({ simulators: [] })).toBeUndefined();
  });
});

describe('connectionFromPeerState', () => {
  it('reads a drop after connecting as reconnecting, and recovers', () => {
    expect(connectionFromPeerState('connecting', 'connecting')).toBe('connecting');
    expect(connectionFromPeerState('connected', 'connecting')).toBe('connected');
    expect(connectionFromPeerState('disconnected', 'connected')).toBe('reconnecting');
    expect(connectionFromPeerState('connecting', 'connected')).toBe('reconnecting');
    expect(connectionFromPeerState('connected', 'reconnecting')).toBe('connected');
  });

  it('never leaves ended, and leaves failed / closed to the host', () => {
    expect(connectionFromPeerState('connected', 'ended')).toBe('ended');
    expect(connectionFromPeerState('failed', 'connected')).toBe('connected');
    expect(connectionFromPeerState('closed', 'reconnecting')).toBe('reconnecting');
  });
});

describe('toEndReason / toErrorCode', () => {
  it('keeps the codes the viewer words and folds the rest into unknown', () => {
    expect(toEndReason('busy')).toBe('busy');
    expect(toEndReason('peer_closed')).toBe('peer_closed');
    expect(toEndReason('relay_unavailable')).toBe('relay_unavailable');
<<<<<<< HEAD
    expect(toEndReason('local_network_denied')).toBe('local_network_denied');
    expect(toEndReason('peer_local_network_denied')).toBe('peer_local_network_denied');
=======
>>>>>>> origin/main
    expect(toEndReason('rejected')).toBe('unknown');
    expect(toErrorCode('consent_denied')).toBe('consent_denied');
    expect(toErrorCode('decoder')).toBe('unknown');
  });
});
