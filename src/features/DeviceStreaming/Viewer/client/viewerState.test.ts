import { describe, expect, it } from 'vitest';

import {
  connectionFromPeerState,
  pickInitialSource,
  type SimulatorEntry,
  toEndReason,
  toErrorCode,
} from './viewerState';

const sim = (udid: string, state: SimulatorEntry['state']): SimulatorEntry => ({
  name: `iPhone ${udid}`,
  runtime: 'iOS 27.2',
  state,
  udid,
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
    expect(toEndReason('rejected')).toBe('unknown');
    expect(toErrorCode('consent_denied')).toBe('consent_denied');
    expect(toErrorCode('decoder')).toBe('unknown');
  });
});
