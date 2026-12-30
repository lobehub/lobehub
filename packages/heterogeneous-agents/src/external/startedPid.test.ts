import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';

import { describe, expect, it, vi } from 'vitest';

import { waitForExternalAgentPid } from './startedPid';

const makeChild = (pid: number | undefined) =>
  Object.assign(new EventEmitter(), { pid }) as unknown as EventEmitter &
    Pick<ChildProcess, 'on' | 'pid'>;

describe('waitForExternalAgentPid', () => {
  it('turns a failed spawn into a thrown reason instead of an unhandled error event', async () => {
    // A real emitter: an 'error' emitted with no listener throws, which would crash the host.
    const child = makeChild(undefined);
    const onError = vi.fn();
    process.nextTick(() =>
      child.emit('error', Object.assign(new Error('spawn /opt/gone ENOENT'), { code: 'ENOENT' })),
    );

    await expect(waitForExternalAgentPid(child, 'external', onError)).rejects.toThrow(
      'Failed to start external: spawn /opt/gone ENOENT',
    );
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it('returns the PID and keeps catching errors for the rest of the child life', async () => {
    const child = makeChild(4242);
    const onError = vi.fn();

    await expect(waitForExternalAgentPid(child, 'hermes', onError)).resolves.toBe(4242);
    expect(() => child.emit('error', new Error('kill EPERM'))).not.toThrow();
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: 'kill EPERM' }));
  });
});
