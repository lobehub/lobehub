import { describe, expect, it } from 'vitest';

import { getPrivateDeviceBlockActions } from './blockActions';

describe('getPrivateDeviceBlockActions', () => {
  it('offers publishing and member choice to the enroller of a device blocked by a fixed agent', () => {
    expect(getPrivateDeviceBlockActions({ block: 'fixed', isEnroller: true })).toEqual([
      'publish',
      'letMembersChoose',
    ]);
  });

  it('offers only publishing when a public agent blocks the private device', () => {
    expect(getPrivateDeviceBlockActions({ block: 'publicAgent', isEnroller: true })).toEqual([
      'publish',
    ]);
  });

  it('never offers publishing a device the caller did not enroll', () => {
    expect(getPrivateDeviceBlockActions({ block: 'fixed', isEnroller: false })).toEqual([
      'letMembersChoose',
    ]);
    expect(getPrivateDeviceBlockActions({ block: 'publicAgent', isEnroller: false })).toEqual([]);
  });
});
