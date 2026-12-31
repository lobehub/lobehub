import { describe, expect, it, vi } from 'vitest';

import { createStreamPlatform } from '../platformStream';

const mac = {
  currentCursor: vi.fn(),
  declareUserActivity: vi.fn(),
  displayAsleep: vi.fn(),
  displayPermissions: vi.fn(),
  dropFiles: vi.fn(),
  focusWindow: vi.fn(),
  listWindows: vi.fn(),
  lockScreen: vi.fn(),
  mainDisplay: vi.fn(),
  openDisplayInput: vi.fn(),
  openDisplayStream: vi.fn(),
  openProcessAudio: vi.fn(),
  openSimulatorInput: vi.fn(),
  openSimulatorStream: vi.fn(),
  openWindowStream: vi.fn(),
  requestDisplayPermissions: vi.fn(),
  screenLocked: vi.fn(),
  tapKey: vi.fn(),
  typeText: vi.fn(),
  windowAtPoint: vi.fn(),
  windowFrame: vi.fn(),
};
describe('createStreamPlatform', () => {
  it('uses the Mac addon and offers every source on a Mac', () => {
    const platform = createStreamPlatform('darwin', mac as never);

    expect(platform.name).toBe('darwin');
    expect(platform.openDisplayStream).toBe(mac.openDisplayStream);
    expect(platform.listWindows).toBe(mac.listWindows);
    expect(Object.values(platform.supports).every(Boolean)).toBe(true);
    // kVK_ANSI_A
    expect(platform.keyCodeForCode('KeyA')).toBe(0x00);
  });
});
