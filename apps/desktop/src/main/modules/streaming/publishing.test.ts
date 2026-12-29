import { describe, expect, it } from 'vitest';

import { electronPublishesDesktop, publishesDesktop, remoteControlOff } from './publishing';

describe('publishesDesktop', () => {
  it('publishes from a Mac', () => {
    expect(publishesDesktop('darwin', 'missing')).toBe(true);
  });

  it('publishes from Windows only while the remote control service runs', () => {
    expect(publishesDesktop('win32', 'running')).toBe(true);
    expect(publishesDesktop('win32', 'stopped')).toBe(false);
    expect(publishesDesktop('win32', 'missing')).toBe(false);
    expect(publishesDesktop('win32', 'unknown')).toBe(false);
  });

  it('never publishes from other platforms', () => {
    expect(publishesDesktop('linux', 'running')).toBe(false);
  });
});

describe('electronPublishesDesktop', () => {
  it('leaves Windows to the service: the app itself publishes only on a Mac', () => {
    expect(electronPublishesDesktop('darwin')).toBe(true);
    expect(electronPublishesDesktop('win32')).toBe(false);
    expect(electronPublishesDesktop('linux')).toBe(false);
  });
});

describe('remoteControlOff', () => {
  it('is Windows with the service not running', () => {
    expect(remoteControlOff('win32', 'missing')).toBe(true);
    expect(remoteControlOff('win32', 'stopped')).toBe(true);
    expect(remoteControlOff('win32', 'running')).toBe(false);
    expect(remoteControlOff('darwin', 'missing')).toBe(false);
    expect(remoteControlOff('linux', 'missing')).toBe(false);
  });
});
