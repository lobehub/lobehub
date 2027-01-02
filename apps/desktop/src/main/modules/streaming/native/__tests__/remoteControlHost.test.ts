import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from 'vitest';

import {
  type RemoteControlAccount,
  remoteControlCondition,
  setRemoteControlFacts,
} from '../remoteControlCondition';
import { createRemoteControlHost } from '../remoteControlHost';
import type { WindowsRemoteControl } from '../remoteControlLink';
import { setRemoteControlServiceState } from '../remoteControlService';

const ACCOUNT: RemoteControlAccount = {
  gatewayUrl: 'wss://gateway.lobehub.com',
  serverUrl: 'https://app.lobehub.com',
  userId: 'user-1',
};

let supervisor: { isReady: boolean; speaksOtherProtocol: boolean };
let pinned: RemoteControlAccount | undefined;
let consoleUser: string;
let reregister: Mock<() => void>;

const make = () =>
  createRemoteControlHost({
    consoleCheckDelayMs: 100,
    log: () => {},
    pinned: () => pinned,
    remote: { account: () => ACCOUNT, supervisor } as unknown as WindowsRemoteControl,
    reregister,
    run: async () => ({ exitCode: 0, output: `${consoleUser}\r\n` }),
    secret: () => 'ab'.repeat(32),
  });

beforeEach(() => {
  vi.useFakeTimers();
  supervisor = { isReady: true, speaksOtherProtocol: false };
  pinned = ACCOUNT;
  consoleUser = 'same';
  reregister = vi.fn<() => void>();
  setRemoteControlServiceState('running');
  setRemoteControlFacts({ accountMatches: false, otherProtocol: false, otherUser: false });
});

afterEach(() => {
  vi.useRealTimers();
  setRemoteControlServiceState('unknown');
});

describe('createRemoteControlHost', () => {
  it('registers again only when what viewers are told changes', () => {
    const host = make();
    host.changed();
    expect(remoteControlCondition()).toBe('on');
    expect(reregister).toHaveBeenCalledTimes(1);
    host.changed();
    expect(reregister).toHaveBeenCalledTimes(1);
    host.reregister();
    expect(reregister).toHaveBeenCalledTimes(2);
  });

  it('tells viewers another Windows user is at the PC once the publisher went away for them', async () => {
    const host = make();
    host.changed();
    // Switched to another Windows user: the service stops the publisher, its link drops.
    supervisor.isReady = false;
    consoleUser = 'other';
    host.changed();
    await vi.advanceTimersByTimeAsync(100);
    expect(remoteControlCondition()).toBe('otherUser');
    expect(reregister).toHaveBeenCalledTimes(2);
    expect(host.status('running').issue).toBe('otherUser');

    // Back: the publisher runs for them again.
    supervisor.isReady = true;
    host.changed();
    expect(remoteControlCondition()).toBe('on');
    expect(reregister).toHaveBeenCalledTimes(3);
  });

  it('takes a publisher restart for what it is: the same user is still at the console', async () => {
    const host = make();
    host.changed();
    supervisor.isReady = false;
    host.changed();
    await vi.advanceTimersByTimeAsync(100);
    expect(remoteControlCondition()).toBe('on');
  });

  it('says why a running service does not serve this account, and when it starts without UAC', () => {
    pinned = { ...ACCOUNT, userId: 'user-0' };
    const host = make();
    expect(host.status('running')).toEqual({ issue: 'otherAccount', startsWithoutPrompt: false });
    expect(host.status('stopped')).toEqual({ issue: undefined, startsWithoutPrompt: false });
    pinned = ACCOUNT;
    expect(host.status('stopped')).toEqual({ issue: undefined, startsWithoutPrompt: true });
    supervisor.speaksOtherProtocol = true;
    expect(host.status('running')).toEqual({ issue: 'outdated', startsWithoutPrompt: false });
  });
});
