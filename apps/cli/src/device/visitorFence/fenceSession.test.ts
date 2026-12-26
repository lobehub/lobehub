import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { VisitorFenceSession } from './fence';

const mocks = vi.hoisted(() => ({ child: undefined as any }));
vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  spawn: () => mocks.child,
}));

const open = () =>
  new VisitorFenceSession({
    onExit: vi.fn(),
    proxyPort: 1,
    root: '/srv/v',
    sharedPaths: [],
  });

beforeEach(() => {
  const [stdin, stdout, stderr, channel] = Array.from({ length: 4 }, () => new PassThrough());
  mocks.child = Object.assign(new EventEmitter(), {
    stderr,
    stdin,
    stdio: [stdin, stdout, stderr, channel],
    stdout,
  });
});

// The session that follows a full one used to let its first write through.
describe('whether a new session is full', () => {
  it('waits for the first measurement', async () => {
    const answer = open().isFull();
    mocks.child.stdout.write(`${JSON.stringify({ event: 'ready', full: true })}\n`);
    await expect(answer).resolves.toBe(true);
  });

  it('does not wait for a session that never started', async () => {
    const session = open();
    const answer = session.isFull();
    mocks.child.emit('close');
    await expect(answer).resolves.toBe(false);
    await expect(session.call({ kind: 'tool', name: 'writeFile', params: {} }, 1)).rejects.toThrow(
      'ended',
    );
  });
});
