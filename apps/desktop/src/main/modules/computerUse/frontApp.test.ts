import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ensureAppInFront, readFrontApp } from './frontApp';

const { execFile } = vi.hoisted(() => ({ execFile: vi.fn() }));
vi.mock('node:child_process', () => ({ execFile }));

const PERSON = 1;
const AGENT = 2;

/** A Mac with one app in front, on which the script brings another forward, or silently does not. */
const createMac = ({ front, obeys = true }: { front?: number; obeys?: boolean }) => {
  let current = front;
  execFile.mockImplementation(
    (file: string, args: string[], _: object, done: (error: null, result: object) => void) => {
      if (file.endsWith('osascript') && obeys) current = Number(args.at(-1));
      const serial = args[0] === 'front' ? 'ASN:0x0-0x1:\n' : '';
      const info =
        args[0] === 'info' && current
          ? `"CFBundleIdentifier"="app.${current}"\n"pid"=${current}\n`
          : '';
      done(null, { stderr: '', stdout: serial + info });
    },
  );
};
const scriptRuns = () => execFile.mock.calls.filter(([file]) => file.endsWith('osascript')).length;

describe('frontApp', () => {
  beforeEach(() => {
    execFile.mockReset();
  });

  it('reads which app is in front', async () => {
    createMac({ front: PERSON });
    await expect(readFrontApp()).resolves.toEqual({
      applicationId: 'app.1',
      processId: PERSON,
    });
  });

  it('knows no app when the system does not tell', async () => {
    createMac({});
    await expect(readFrontApp()).resolves.toBeUndefined();
  });

  it('leaves an app alone that is in front already', async () => {
    createMac({ front: PERSON });
    await ensureAppInFront(PERSON);
    expect(scriptRuns()).toBe(0);
  });

  it('brings an app forward that is not', async () => {
    createMac({ front: AGENT });
    await ensureAppInFront(PERSON);
    await expect(readFrontApp()).resolves.toEqual({
      applicationId: 'app.1',
      processId: PERSON,
    });
  });

  it('fails when the app stays behind, instead of reporting success', async () => {
    createMac({ front: AGENT, obeys: false });
    await expect(ensureAppInFront(PERSON)).rejects.toThrow('did not come to the front');
  });
});
