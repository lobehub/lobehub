import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  parseSttyEcho,
  parseSttyLineMode,
  probeTerminalState,
  type SpawnLike,
  ttyDevicePath,
  typeIntoSecureField,
} from '../platform';

const fakeSpawn = (reply: object) => {
  const calls: { args: string[]; stdin: string }[] = [];
  const spawnImpl = ((_: string, args: string[]) => {
    const child = new EventEmitter() as EventEmitter & {
      stderr: PassThrough;
      stdin: PassThrough;
      stdout: PassThrough;
    };
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    const call = { args, stdin: '' };
    calls.push(call);
    child.stdin.on('data', (chunk: Buffer) => (call.stdin += chunk.toString('utf8')));
    child.stdin.on('finish', () => {
      child.stdout.end(JSON.stringify(reply));
      setImmediate(() => child.emit('close', 0));
    });
    return child;
  }) as unknown as SpawnLike;
  return { calls, spawnImpl };
};

describe('typeIntoSecureField', () => {
  const platform = process.platform;
  afterEach(() => Object.defineProperty(process, 'platform', { value: platform }));

  it('sends the secret on stdin, never in argv', async () => {
    Object.defineProperty(process, 'platform', { value: 'darwin' });
    const { calls, spawnImpl } = fakeSpawn({
      role: 'AXTextField',
      subrole: 'AXSecureTextField',
      typed: true,
    });
    const result = await typeIntoSecureField(new TextEncoder().encode('p@ss"word'), {
      expectApp: '/Applications/Safari.app',
      spawnImpl,
    });

    expect(result.typed).toBe(true);
    expect(calls[0].args.join(' ')).not.toContain('p@ss');
    expect(JSON.parse(calls[0].stdin)).toEqual({
      expectApp: '/Applications/Safari.app',
      secret: 'p@ss"word',
    });
  });

  it('probes without sending any secret', async () => {
    Object.defineProperty(process, 'platform', { value: 'darwin' });
    const { calls, spawnImpl } = fakeSpawn({
      appName: 'Notes',
      appPath: '/System/Applications/Notes.app',
      role: 'AXTextArea',
      subrole: '',
      typed: false,
    });
    const result = await typeIntoSecureField(undefined, { spawnImpl });
    expect(result).toEqual({
      app: { name: 'Notes', path: '/System/Applications/Notes.app' },
      focused: { role: 'AXTextArea', subrole: '' },
      typed: false,
    });
    expect(JSON.parse(calls[0].stdin)).toEqual({ probeOnly: true });
  });
});

describe('probeTerminalState', () => {
  it('reads the foreground command and echo state of the pty', async () => {
    const exec = vi.fn(async (file: string, args: string[]) => {
      if (file === '/bin/ps' && args[1] === 'tty=,tpgid=') return { stdout: 'ttys004  8123\n' };
      if (file === '/bin/ps' && args[1] === 'args=') return { stdout: 'sudo -v\n' };
      if (file === '/bin/ps') return { stdout: '/usr/bin/sudo\n' };
      return { stdout: 'lflags: icanon isig iexten -echo echoe echok\n' };
    });
    await expect(probeTerminalState(42, exec)).resolves.toEqual({
      argv: ['sudo', '-v'],
      echo: false,
      foregroundCommand: '/usr/bin/sudo',
      lineMode: true,
    });
    expect(exec).toHaveBeenCalledWith('/bin/ps', ['-o', 'comm=', '-p', '8123']);
  });

  it('gives up when the process has no terminal', async () => {
    const exec = vi.fn(async () => ({ stdout: '??  0\n' }));
    await expect(probeTerminalState(42, exec)).resolves.toBeUndefined();
    exec.mockResolvedValueOnce({ stdout: '?  -1\n' });
    await expect(probeTerminalState(42, exec)).resolves.toBeUndefined();
  });

  it('reads the echo state of a Linux pseudo-terminal at its own path', async () => {
    const exec = vi.fn(async (file: string, args: string[]) => {
      if (file === '/bin/ps' && args[1] === 'tty=,tpgid=') return { stdout: 'pts/3  8123\n' };
      if (file === '/bin/ps' && args[1] === 'args=') return { stdout: 'sudo -v\n' };
      if (file === '/bin/ps') return { stdout: 'sudo\n' };
      return { stdout: 'isig icanon iexten -echo echoe echok\n' };
    });
    await expect(probeTerminalState(42, exec)).resolves.toMatchObject({ echo: false });
    expect(exec).toHaveBeenCalledWith('/bin/stty', ['-a', expect.any(String), '/dev/pts/3']);
  });
});

describe('ttyDevicePath', () => {
  it('maps what ps prints on macOS and Linux to the device', () => {
    expect(ttyDevicePath('ttys004')).toBe('/dev/ttys004');
    expect(ttyDevicePath('s004')).toBe('/dev/ttys004');
    expect(ttyDevicePath('pts/0')).toBe('/dev/pts/0');
    expect(ttyDevicePath('tty1')).toBe('/dev/tty1');
    expect(ttyDevicePath('??')).toBeUndefined();
    expect(ttyDevicePath('?')).toBeUndefined();
    expect(ttyDevicePath('pts/../../etc')).toBeUndefined();
  });
});

describe('parseSttyEcho', () => {
  it('tells -echo from echo and ignores echoe/echok', () => {
    expect(parseSttyEcho('icanon -echo echoe echok')).toBe(false);
    expect(parseSttyEcho('icanon echo echoe echok')).toBe(true);
    expect(parseSttyEcho('echoe echok')).toBeUndefined();
  });
});

describe('parseSttyLineMode', () => {
  it('tells a line read from a program that reads key by key', () => {
    expect(parseSttyLineMode('lflags: icanon isig iexten -echo')).toBe(true);
    expect(parseSttyLineMode('lflags: -icanon isig iexten -echo')).toBe(false);
  });
});
