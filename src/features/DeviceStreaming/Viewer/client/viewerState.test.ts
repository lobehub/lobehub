import { describe, expect, it } from 'vitest';

import device from '@/locales/default/device';

import {
  connectionFromPeerState,
  desktopGroupKey,
  DISPLAY_SOURCE,
  fromSourceValue,
  isAndroidValue,
  isDesktopValue,
  pickInitialSource,
  type SimulatorEntry,
  STREAM_END_REASONS,
  STREAM_ERROR_CODES,
  streamsWindows,
  takesFiles,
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
      { kind: 'android' as const, serial: '192.168.1.5:5555' },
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

  it('tells a phone apart: touch input, not the desktop', () => {
    const value = toSourceValue({ kind: 'android', serial: 'R5CT1234' });
    expect(isAndroidValue(value)).toBe(true);
    expect(isDesktopValue(value)).toBe(false);
    expect(isAndroidValue('ABC-123')).toBe(false);
  });
});

describe('pickInitialSource', () => {
  const display = { available: true };

  it('opens the desktop, even with a Simulator booted', () => {
    expect(pickInitialSource({ display, simulators: [] })).toBe(DISPLAY_SOURCE);
    expect(pickInitialSource({ display, simulators: [sim('A', 'booted')] })).toBe(DISPLAY_SOURCE);
  });

  it('prefers the Simulator the window was opened for, booted or not', () => {
    const simulators = [sim('A', 'booted'), sim('B', 'shutdown')];
    expect(pickInitialSource({ display, simulators }, { preferredUdid: 'B' })).toBe('B');
  });

  it('stays with Simulators when the one it was opened for is gone', () => {
    const simulators = [sim('A', 'shutdown'), sim('B', 'booted'), sim('C', 'booted')];
    expect(pickInitialSource({ display, simulators }, { preferredUdid: 'gone' })).toBe('B');
  });

  it('falls back to a booted Simulator when the desktop cannot be streamed', () => {
    const simulators = [sim('A', 'shutdown'), sim('B', 'booted')];
    expect(pickInitialSource({ display: { available: false }, simulators })).toBe('B');
  });

  it('never asks for the desktop from a host that shows Simulators only', () => {
    const options = { simulatorsOnly: true };
    expect(pickInitialSource({ display, simulators: [sim('A', 'booted')] }, options)).toBe('A');
    expect(
      pickInitialSource({ display, simulators: [sim('A', 'shutdown')] }, options),
    ).toBeUndefined();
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
    expect(toEndReason('local_network_denied')).toBe('local_network_denied');
    expect(toEndReason('peer_local_network_denied')).toBe('peer_local_network_denied');
    expect(toEndReason('remote_control_off')).toBe('remote_control_off');
    expect(toEndReason('made_up')).toBe('unknown');
    expect(toErrorCode('consent_denied')).toBe('consent_denied');
    expect(toErrorCode('decoder')).toBe('unknown');
  });

  it('has words for every code a session can end with or a publisher can report', () => {
    const copy = device as Record<string, string>;
    const missing = [
      ...[...STREAM_END_REASONS, 'unknown'].map((reason) => `streaming.ended.${reason}`),
      ...[...STREAM_ERROR_CODES, 'unknown'].map((code) => `streaming.error.${code}`),
    ].filter((key) => !copy[key]);
    expect(missing).toEqual([]);
  });

  it('words every reason the gateway, the publishers and the helpers end a session with', () => {
    // apps/stream-mac (StreamHelper), native/remote-control-win in LobeHub Cloud (SessionManager), the session
    // manager here and the device gateway's streamSignal: keep in step when one adds a reason.
    for (const reason of [
      'app_gone',
      'app_quit',
      'busy',
      'closed',
      'connect_timeout',
      'connection_failed',
      'connection_lost',
      'disconnected_on_host',
      'helper_gone',
      'host_exited',
      'host_restarting',
      'host_start_failed',
      'host_stopped',
      'identity_changed',
      'identity_invalid',
      'local_network_denied',
      'not_personal',
      'peer_closed',
      'peer_local_network_denied',
      'publisher_failed',
      'publishing_unavailable',
      'rejected',
      'relay_unavailable',
      'remote_control_off',
      'remote_control_other_account',
      'remote_control_other_user',
      'remote_control_outdated',
      'remote_control_unreachable',
      'remote_control_asking',
      'remote_control_declined',
      'remote_control_failed',
      'replaced',
      'self',
      'signed_out',
      'target_cannot_stream',
      'target_offline',
      'viewer_closed',
      'viewer_failed',
    ]) {
      expect(toEndReason(reason)).toBe(reason);
    }
  });
});

describe('what the publisher offers', () => {
  it('offers windows and file drops unless a Windows PC says it has neither', () => {
    // A Mac, also one that predates the fields.
    expect(streamsWindows({ windows: true })).toBe(true);
    expect(streamsWindows({})).toBe(true);
    expect(takesFiles({})).toBe(true);
    expect(desktopGroupKey({})).toBe('streaming.source.groupMac');
    // A Windows PC.
    const pc = { files: false, platform: 'win32', windows: false };
    expect(streamsWindows(pc)).toBe(false);
    expect(takesFiles(pc)).toBe(false);
    expect(desktopGroupKey(pc)).toBe('streaming.source.groupPc');
  });
});
