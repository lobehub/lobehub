import { describe, expect, it } from 'vitest';

import {
  remoteControlCondition,
  type RemoteControlFacts,
  sameAccount,
} from './native/remoteControlCondition';
import {
  electronPublishesDesktop,
  publishesDesktop,
  publishRefusal,
  remoteControlMetadata,
} from './publishing';

const ready: RemoteControlFacts = { accountMatches: true, otherProtocol: false, otherUser: false };

describe('remoteControlCondition', () => {
  it('is on only while the service runs for this account', () => {
    expect(remoteControlCondition('running', ready)).toBe('on');
    expect(remoteControlCondition('stopped', ready)).toBe('off');
    expect(remoteControlCondition('missing', ready)).toBe('off');
    expect(remoteControlCondition('unknown', ready)).toBe('off');
    // Turned on while another LobeHub account was signed in: off for this one.
    expect(remoteControlCondition('running', { ...ready, accountMatches: false })).toBe('off');
  });

  it('says why a running service cannot stream', () => {
    expect(remoteControlCondition('running', { ...ready, otherUser: true })).toBe('otherUser');
    expect(remoteControlCondition('running', { ...ready, otherProtocol: true })).toBe('outdated');
  });
});

describe('sameAccount', () => {
  const account = {
    gatewayUrl: 'wss://gateway.lobehub.com',
    serverUrl: 'https://app.lobehub.com',
    userId: 'user-1',
  };

  it('compares the user and the origins of the server and the gateway', () => {
    expect(
      sameAccount(account, {
        gatewayUrl: 'https://GATEWAY.lobehub.com:443/ws',
        serverUrl: 'https://app.lobehub.com/',
        userId: 'user-1',
      }),
    ).toBe(true);
    expect(sameAccount(account, { ...account, userId: 'user-2' })).toBe(false);
    expect(sameAccount(account, { ...account, serverUrl: 'http://10.0.0.85:3070' })).toBe(false);
    expect(sameAccount(account, { ...account, gatewayUrl: 'ws://127.0.0.1:8795' })).toBe(false);
    expect(sameAccount(account, undefined)).toBe(false);
  });
});

describe('publishesDesktop', () => {
  it('publishes from a Mac', () => {
    expect(publishesDesktop('darwin', 'off')).toBe(true);
  });

  it('publishes from Windows only while remote control is on for this account', () => {
    expect(publishesDesktop('win32', 'on')).toBe(true);
    expect(publishesDesktop('win32', 'off')).toBe(false);
    expect(publishesDesktop('win32', 'otherUser')).toBe(false);
    expect(publishesDesktop('win32', 'outdated')).toBe(false);
  });

  it('never publishes from other platforms', () => {
    expect(publishesDesktop('linux', 'on')).toBe(false);
  });
});

describe('electronPublishesDesktop', () => {
  it('leaves Windows to the service: the app itself publishes only on a Mac', () => {
    expect(electronPublishesDesktop('darwin')).toBe(true);
    expect(electronPublishesDesktop('win32')).toBe(false);
    expect(electronPublishesDesktop('linux')).toBe(false);
  });
});

describe('remoteControlMetadata', () => {
  it('tells viewers why a Windows PC cannot be streamed', () => {
    expect(remoteControlMetadata('win32', 'off')).toBe('off');
    expect(remoteControlMetadata('win32', 'otherUser')).toBe('otherUser');
    expect(remoteControlMetadata('win32', 'on')).toBeUndefined();
    expect(remoteControlMetadata('win32', 'outdated')).toBeUndefined();
    expect(remoteControlMetadata('darwin', 'off')).toBeUndefined();
    expect(remoteControlMetadata('linux', 'off')).toBeUndefined();
  });
});

describe('publishRefusal', () => {
  it('tells a viewer why a PC turns its open down, from the state of remote control', () => {
    expect(publishRefusal('win32', 'missing', ready)).toBe('remote_control_off');
    expect(publishRefusal('win32', 'stopped', ready)).toBe('remote_control_off');
    expect(publishRefusal('win32', 'unknown', ready)).toBe('remote_control_off');
    // Running, but turned on while another LobeHub account was signed in.
    expect(publishRefusal('win32', 'running', { ...ready, accountMatches: false })).toBe(
      'remote_control_other_account',
    );
    expect(publishRefusal('win32', 'running', { ...ready, otherUser: true })).toBe(
      'remote_control_other_user',
    );
    expect(publishRefusal('win32', 'running', { ...ready, otherProtocol: true })).toBe(
      'remote_control_outdated',
    );
    // On, yet this app's connection got the open: the service's publisher is not on the gateway.
    expect(publishRefusal('win32', 'running', ready)).toBe('remote_control_unreachable');
  });

  it('says only that a desktop does not publish on other platforms', () => {
    expect(publishRefusal('linux', 'missing', ready)).toBe('publishing_unavailable');
  });
});
