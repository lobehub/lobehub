import { describe, expect, it } from 'vitest';

import {
  buildAuvActionKey,
  buildAuvRepeatSignal,
  buildAuvResultKey,
  withAuvRepeatSignal,
} from './repeatSignal';

describe('AUV repeatSignal', () => {
  it('buckets nearby pointer coordinates into one 32px actionKey and separates distant ones', () => {
    const a = buildAuvActionKey(['invoke', 'input.clickPoint', '434', '224']);
    const b = buildAuvActionKey(['invoke', 'input.clickPoint', '438', '224']);
    const far = buildAuvActionKey(['invoke', 'input.clickPoint', '500', '224']);

    expect(a).toBeDefined();
    expect(a).toBe(b);
    expect(far).not.toBe(a);
  });

  it('normalizes flag order and coordinate flags while preserving distinct non-coordinate flags', () => {
    const flagOrderA = buildAuvActionKey([
      'invoke',
      'input.clickPoint',
      '--button',
      'right',
      '--x',
      '434',
      '--y=224',
    ]);
    const flagOrderB = buildAuvActionKey([
      'invoke',
      'input.clickPoint',
      '--y',
      '230',
      '--x=440',
      '--button=right',
    ]);
    const differentPolicy = buildAuvActionKey([
      'invoke',
      'input.clickPoint',
      '--button',
      'right',
      '--x',
      '434',
      '--y',
      '224',
      '--input-policy',
      'background-only',
    ]);

    expect(flagOrderA).toBe(flagOrderB);
    expect(differentPolicy).not.toBe(flagOrderA);
  });

  it('returns undefined for non-coordinate commands and help invocations', () => {
    expect(
      buildAuvActionKey(['invoke', 'display.captureRegion', '0', '0', '800', '600']),
    ).toBeUndefined();
    expect(buildAuvActionKey(['invoke', 'window.list'])).toBeUndefined();
    expect(buildAuvActionKey(['invoke', 'input.clickPoint', '--help'])).toBeUndefined();
    expect(buildAuvActionKey([])).toBeUndefined();
    expect(buildAuvActionKey(undefined)).toBeUndefined();
  });

  it('strips AUV volatile keys from JSON content to build a stable resultKey', () => {
    const outputA = JSON.stringify({
      argv: ['invoke', 'input.clickPoint', '434', '224'],
      ok: true,
      result: {
        requested_point: { x: 434, y: 224 },
        screen_point: { x: 434, y: 224 },
        selected_path: 'foreground',
        stack_index: 12,
      },
      run_id: 'run_aaa',
      store_root: '/tmp/auv-a',
    });
    const outputB = JSON.stringify({
      argv: ['invoke', 'input.clickPoint', '438', '224'],
      ok: true,
      result: {
        requested_point: { x: 438, y: 224 },
        screen_point: { x: 438, y: 224 },
        selected_path: 'foreground',
        stack_index: 13,
      },
      run_id: 'run_bbb',
      store_root: '/tmp/auv-b',
    });
    const differentOutcome = JSON.stringify({
      argv: ['invoke', 'input.clickPoint', '438', '224'],
      ok: true,
      result: {
        requested_point: { x: 438, y: 224 },
        screen_point: { x: 438, y: 224 },
        selected_path: 'background',
        stack_index: 14,
      },
      run_id: 'run_ccc',
      store_root: '/tmp/auv-c',
    });

    expect(buildAuvResultKey(outputA)).toBe(buildAuvResultKey(outputB));
    expect(buildAuvResultKey(outputA)).not.toBe(buildAuvResultKey(differentOutcome));
    expect(buildAuvResultKey('not json')).toBeUndefined();
  });

  it('attaches repeatSignal only to successful coordinate commands', () => {
    const okResult = withAuvRepeatSignal(
      { argv: ['invoke', 'input.clickPoint', '434', '224'] },
      { content: '{"ok":true,"run_id":"r1"}', success: true },
    );
    expect(okResult.repeatSignal).toEqual({
      actionKey: 'input.clickPoint|13,7',
      hint: expect.stringContaining('capture the screen'),
      resultKey: '{"ok":true}',
      scope: 'input.clickPoint',
    });

    const failedResult = buildAuvRepeatSignal(
      { argv: ['invoke', 'input.clickPoint', '434', '224'] },
      { content: '{"ok":false}', success: false },
    );
    expect(failedResult).toBeUndefined();

    const captureResult = withAuvRepeatSignal(
      { argv: ['invoke', 'display.captureRegion', '0', '0', '800', '600'] },
      { content: '{"ok":true}', success: true },
    );
    expect(captureResult.repeatSignal).toBeUndefined();
  });
});
