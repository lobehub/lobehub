import { describe, expect, it } from 'vitest';

import { toShellKillReply, toShellStatusReply } from '../shellCommand';

describe('toShellStatusReply', () => {
  it('reads a command that still runs', () => {
    expect(
      toShellStatusReply({ content: '', state: { running: true, success: true }, success: true }),
    ).toEqual({ observation: { running: true }, status: 'ok' });
  });

  it('reads a command that exited', () => {
    expect(
      toShellStatusReply({
        content: '',
        state: { exitCode: 1, running: false, success: true },
        success: true,
      }),
    ).toEqual({ observation: { exitCode: 1, running: false }, status: 'ok' });
  });

  it('reads a shell the device no longer knows as gone', () => {
    expect(
      toShellStatusReply({
        content: 'Shell ID sh-1 not found in this device process.',
        state: { error: 'Shell ID sh-1 not found in this device process.', success: false },
        success: false,
      }),
    ).toMatchObject({ observation: { notFound: true, running: false }, status: 'ok' });
  });

  it('reports an unreachable device without guessing the command state', () => {
    expect(
      toShellStatusReply({ content: 'Device is offline', error: 'DEVICE_OFFLINE', success: false }),
    ).toEqual({ error: 'DEVICE_OFFLINE', status: 'unreachable' });
  });
});

describe('toShellKillReply', () => {
  it('accepts a kill the device carried out', () => {
    expect(
      toShellKillReply({ content: '', state: { commandId: 'sh-1', success: true }, success: true }),
    ).toEqual({ status: 'ok' });
  });

  it('reports a kill the device refused', () => {
    expect(
      toShellKillReply({
        content: 'Shell ID sh-1 not found',
        state: { commandId: 'sh-1', error: 'Shell ID sh-1 not found', success: false },
        success: true,
      }),
    ).toEqual({ error: 'Shell ID sh-1 not found', status: 'failed' });
  });

  it('reports an unreachable device', () => {
    expect(
      toShellKillReply({ content: 'offline', error: 'DEVICE_OFFLINE', success: false }),
    ).toEqual({ error: 'DEVICE_OFFLINE', status: 'unreachable' });
  });
});
