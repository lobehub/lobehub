import { describe, expect, it } from 'vitest';

import {
  getPrivateDeviceBlock,
  getTargetHint,
  getTargetSelectValue,
} from './heteroTargetSelection';

describe('getPrivateDeviceBlock', () => {
  it('blocks a private device on the shared row of a public workspace agent', () => {
    expect(
      getPrivateDeviceBlock({
        canManageAgent: true,
        isWorkspaceAgent: true,
        visibility: 'public',
      }),
    ).toBe('publicAgent');
  });

  it('blocks a private device on a public fixed agent, which the server rejects', () => {
    expect(
      getPrivateDeviceBlock({
        canManageAgent: true,
        isWorkspaceAgent: true,
        selectionPolicy: 'fixed',
        visibility: 'public',
      }),
    ).toBe('fixed');
  });

  it("allows the owner's private device on a private fixed agent until it is published", () => {
    expect(
      getPrivateDeviceBlock({
        canManageAgent: true,
        isWorkspaceAgent: true,
        selectionPolicy: 'fixed',
        visibility: 'private',
      }),
    ).toBeUndefined();
  });

  it("allows the owner's private device on a private agent", () => {
    expect(
      getPrivateDeviceBlock({
        canManageAgent: true,
        isWorkspaceAgent: true,
        selectionPolicy: 'member',
        visibility: 'private',
      }),
    ).toBeUndefined();
  });

  it("blocks a member's private device too: their pick writes the shared row", () => {
    expect(
      getPrivateDeviceBlock({
        canManageAgent: false,
        isWorkspaceAgent: true,
        visibility: 'public',
      }),
    ).toBe('publicAgent');
  });

  it('never blocks for a personal agent', () => {
    expect(
      getPrivateDeviceBlock({ canManageAgent: true, isWorkspaceAgent: false }),
    ).toBeUndefined();
  });
});

describe('getTargetSelectValue', () => {
  it('selects the bound device', () => {
    expect(getTargetSelectValue('device', 'device-us-1')).toBe('device:device-us-1');
  });

  it('selects this desktop or the sandbox', () => {
    expect(getTargetSelectValue('local', 'device-us-1')).toBe('target:local');
    expect(getTargetSelectValue('sandbox', undefined)).toBe('target:sandbox');
  });

  it('leaves the placeholder when nothing runnable is chosen', () => {
    expect(getTargetSelectValue('device', undefined)).toBeUndefined();
    expect(getTargetSelectValue('none', undefined)).toBeUndefined();
    expect(getTargetSelectValue('auto', undefined)).toBeUndefined();
  });

  it('selects "No device" and "Auto" for a LobeHub agent, which lists them as choices', () => {
    expect(getTargetSelectValue('none', undefined, { builtin: true })).toBe('target:none');
    expect(getTargetSelectValue('auto', undefined, { builtin: true })).toBe('target:auto');
    expect(getTargetSelectValue('device', undefined, { builtin: true })).toBeUndefined();
  });
});

describe('getTargetHint', () => {
  it('explains a fixed environment before anything else', () => {
    expect(getTargetHint({ isOverridden: true, isSelectable: false })).toBe('fixed');
  });

  it("says when the caller's own pick applies", () => {
    expect(getTargetHint({ isOverridden: true, isSelectable: true })).toBe('overridden');
  });

  it('otherwise describes what the default sets', () => {
    expect(getTargetHint({ isOverridden: false, isSelectable: true })).toBe('default');
  });
});
