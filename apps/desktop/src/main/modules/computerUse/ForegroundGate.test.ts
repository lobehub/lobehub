import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ForegroundGate, type FrontWindow } from './ForegroundGate';
import type { ReturnWatch } from './returnWatcher';

const EDITOR: FrontWindow = { applicationId: 'app.editor', id: 'editor', processId: 1 };
const WECHAT: FrontWindow = { applicationId: 'app.wechat', id: 'wechat', processId: 2 };
const BROWSER: FrontWindow = { applicationId: 'app.browser', id: 'browser', processId: 3 };
/** Apps in front without a window the system names: none is open, or a pop-up has the focus. */
const DESKTOP: FrontWindow = { processId: 4 };
const WINDOWLESS_WECHAT: FrontWindow = { applicationId: 'app.wechat', processId: 2 };

/** A computer on which input, by a person or by AUV, resets one idle clock in whole seconds. */
const createComputer = () => {
  let front: FrontWindow | undefined = EDITOR;
  let lastInputAt = Date.now() - 60_000;
  const stopReturnWatch = vi.fn();
  const input = () => {
    lastInputAt = Date.now();
  };
  const desktop = {
    focusWindow: vi.fn(async (window: FrontWindow) => {
      front = window;
    }),
    readFrontWindow: vi.fn(async () => front),
    readIdleSeconds: () => Math.floor((Date.now() - lastInputAt) / 1000),
    readWindowProcessId: async (id: string) =>
      [EDITOR, WECHAT, BROWSER].find((window) => window.id === id)?.processId,
    watchForReturn: vi.fn((_: ReturnWatch) => stopReturnWatch),
  };
  /** An AUV command that brings `window` forward and sends input to it. */
  const act = (window?: FrontWindow) =>
    vi.fn(async () => {
      if (window) front = window;
      await vi.advanceTimersByTimeAsync(250);
      input();
      return front?.id;
    });
  return {
    act,
    desktop,
    front: () => front?.id,
    gate: new ForegroundGate(desktop),
    input,
    bringForward: (window: FrontWindow) => {
      front = window;
    },
    stopReturnWatch,
    switchTo: (window: FrontWindow) => {
      input();
      front = window;
    },
  };
};

/** The `--target` that names an app. */
const named = ({ applicationId }: FrontWindow) => ({ applicationId: applicationId! });

/** An AUV command that only reads. */
const capture = async () => 'picture';

const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);

/** Lets the time pass that a run waits for a window that does not show up. */
const settle = async <T>(run: Promise<T>) => {
  for (let step = 0; step < 15; step += 1) await wait(100);
  return run;
};

describe('ForegroundGate', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: 1_000_000_300 });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('runs at once when nobody has touched the computer', async () => {
    const { act, gate } = createComputer();

    await expect(gate.run('target', act(WECHAT), named(WECHAT))).resolves.toEqual({
      ran: true,
      value: 'wechat',
    });
  });

  it('waits until the person has been quiet for two seconds', async () => {
    const { act, gate, input } = createComputer();
    const command = act(WECHAT);
    input();
    const run = gate.run('target', command, named(WECHAT));

    await wait(1500);
    input();
    await wait(1900);
    expect(command).not.toHaveBeenCalled();

    await wait(200);
    expect(command).toHaveBeenCalledOnce();
    await run;
  });

  it('does not run when the person keeps using the computer for thirty seconds', async () => {
    const { act, front, gate, input } = createComputer();
    const command = act(WECHAT);
    const typing = setInterval(input, 300);
    input();
    const run = gate.run('target', command, named(WECHAT));

    await wait(30_200);
    clearInterval(typing);

    await expect(run).resolves.toEqual({ ran: false });
    expect(command).not.toHaveBeenCalled();
    expect(front()).toBe('editor');
  });

  it('gives up on every waiting command after its own thirty seconds, not one after another', async () => {
    const { act, gate, input } = createComputer();
    const typing = setInterval(input, 300);
    input();
    const runs = Promise.all([gate.run('target', act()), gate.run('target', act())]);

    await wait(30_300);
    clearInterval(typing);

    await expect(runs).resolves.toEqual([{ ran: false }, { ran: false }]);
  });

  it.each(['none', 'view'] as const)('never holds back a "%s" command', async (use) => {
    const { desktop, gate, input } = createComputer();
    input();

    await expect(gate.run(use, capture)).resolves.toEqual({ ran: true, value: 'picture' });
    expect(desktop.focusWindow).not.toHaveBeenCalled();
  });

  it('does not take its own input for a person’s', async () => {
    const { act, front, gate } = createComputer();
    await gate.run('target', act(WECHAT), named(WECHAT));
    await wait(5000);
    const second = act(WECHAT);

    await gate.run('target', second, named(WECHAT));

    expect(second).toHaveBeenCalledOnce();
    // Nor does it hand the front back in between: a pop-up would close.
    expect(front()).toBe('wechat');
  });

  it('gives the front back when the person returns, and waits for them again', async () => {
    const { act, front, gate, input } = createComputer();
    await gate.run('target', act(WECHAT), named(WECHAT));
    await wait(4000);
    expect(front()).toBe('wechat');

    input();
    await wait(150);
    expect(front()).toBe('editor');

    const next = act(WECHAT);
    const run = gate.run('target', next, named(WECHAT));
    await wait(1000);
    expect(next).not.toHaveBeenCalled();
    await wait(1200);
    await run;
    expect(next).toHaveBeenCalledOnce();
  });

  it('has the person’s return watched between two steps only', async () => {
    const { act, desktop, gate, stopReturnWatch } = createComputer();
    await gate.run('target', act(WECHAT), named(WECHAT));
    expect(desktop.watchForReturn).toHaveBeenCalledExactlyOnceWith({
      actionEndedAt: Date.now(),
      agentProcessId: 2,
      personProcessId: 1,
    });
    await wait(3000);
    expect(stopReturnWatch).not.toHaveBeenCalled();

    // Its own input must not look like the person's to a watcher of the step before.
    await gate.run('target', async () => expect(stopReturnWatch).toHaveBeenCalledOnce());
    expect(desktop.watchForReturn).toHaveBeenCalledTimes(2);
  });

  it('notices a person who returns within a second of its own input', async () => {
    const { act, front, gate, input } = createComputer();
    await gate.run('target', act(WECHAT), named(WECHAT));
    await wait(500);
    input();
    await wait(300);
    input();

    await wait(600);

    expect(front()).toBe('editor');
  });

  it('gives the front back once it has had nothing to do for a while', async () => {
    const { act, front, gate } = createComputer();
    await gate.run('target', act(WECHAT), named(WECHAT));
    await wait(15_000);
    // A capture between two steps counts as work.
    await gate.run('view', capture);
    await wait(15_000);
    expect(front()).toBe('wechat');

    await wait(5200);

    expect(front()).toBe('editor');
  });

  it('keeps the front while a long read is still running', async () => {
    const { act, front, gate } = createComputer();
    await gate.run('target', act(WECHAT), named(WECHAT));
    const read = gate.run('none', () => new Promise((resolve) => setTimeout(resolve, 60_000)));

    await wait(59_000);
    expect(front()).toBe('wechat');
    await wait(1000);
    await read;
  });

  it('gives the front back to an app that has no window open', async () => {
    const { act, desktop, gate, input, switchTo } = createComputer();
    switchTo(DESKTOP);
    await wait(4000);
    await gate.run('target', act(WECHAT), named(WECHAT));
    await wait(4000);

    input();
    await wait(150);

    expect(desktop.focusWindow).toHaveBeenLastCalledWith(DESKTOP);
  });

  it('gives the front back when the app it brought forward has no window open', async () => {
    const { act, front, gate, input } = createComputer();
    await gate.run('target', act(WINDOWLESS_WECHAT), named(WINDOWLESS_WECHAT));
    await wait(4000);

    input();
    await wait(150);

    expect(front()).toBe('editor');
  });

  it('leaves the person where they went themselves', async () => {
    const { act, desktop, front, gate, switchTo } = createComputer();
    await gate.run('target', act(WECHAT), named(WECHAT));
    await wait(3000);

    switchTo(BROWSER);
    await wait(500);

    expect(front()).toBe('browser');
    expect(desktop.focusWindow).not.toHaveBeenCalled();
  });

  it('types without a target into its own window, not the one it gave back', async () => {
    const { act, front, gate, input } = createComputer();
    await gate.run('target', act(WECHAT), named(WECHAT));
    await wait(3000);
    input();
    await wait(2500);
    expect(front()).toBe('editor');

    await expect(gate.run('current', act())).resolves.toEqual({ ran: true, value: 'wechat' });

    await wait(1500);
    input();
    await wait(150);
    expect(front()).toBe('editor');
  });

  it('acts on the screen it has just looked at', async () => {
    const { act, gate, input } = createComputer();
    await gate.run('target', act(WECHAT), named(WECHAT));
    await wait(3000);
    input();
    await wait(2500);

    await gate.run('view', capture);

    await wait(2500);
    await expect(gate.run('current', act())).resolves.toEqual({ ran: true, value: 'editor' });
  });

  it('does not run without a target when its own window is gone', async () => {
    const { act, desktop, gate, input } = createComputer();
    await gate.run('target', act(WECHAT), named(WECHAT));
    await wait(3000);
    input();
    await wait(2500);
    desktop.focusWindow.mockRejectedValueOnce(new Error('NOT_FOUND'));
    const command = act();

    const runs = [gate.run('current', command), gate.run('current', command)];
    await settle(Promise.all(runs.map((run) => expect(run).rejects.toThrow('Not run'))));
    await wait(130_000);
    await expect(gate.run('current', command)).rejects.toThrow('Not run');
    expect(command).not.toHaveBeenCalled();

    // Naming a window, or looking at the screen, settles what comes next.
    await gate.run('target', act(BROWSER), named(BROWSER));
    await wait(2500);
    await expect(gate.run('current', act())).resolves.toEqual({ ran: true, value: 'browser' });
  });

  it('acts on the screen it looked at after the watcher returned the front, before the gate noticed', async () => {
    const { act, gate, input, bringForward } = createComputer();
    await gate.run('target', act(WECHAT), named(WECHAT));
    await wait(3000);
    input();
    bringForward(EDITOR);

    await gate.run('view', capture);

    await wait(3500);
    await expect(gate.run('current', act())).resolves.toEqual({ ran: true, value: 'editor' });
  });

  it('does not pull the person back from where they went when it only looked at the screen', async () => {
    const { act, desktop, front, gate, switchTo } = createComputer();
    await gate.run('target', act(WECHAT), named(WECHAT));
    await wait(3000);
    switchTo(BROWSER);

    await gate.run('view', capture);
    await wait(3500);

    expect(front()).toBe('browser');
    expect(desktop.focusWindow).not.toHaveBeenCalled();
  });

  it('acts on the screen it looked at, also when the person has moved on since', async () => {
    const { act, gate, switchTo } = createComputer();
    await gate.run('view', capture);
    switchTo(BROWSER);
    await wait(2500);

    await expect(gate.run('current', act())).resolves.toEqual({ ran: true, value: 'editor' });
  });

  it('does not guess which window a picture shows when the front changed while it was taken', async () => {
    const { act, gate, switchTo } = createComputer();
    await gate.run('view', async () => switchTo(BROWSER));
    await wait(2500);
    const command = act();

    await expect(gate.run('current', command)).rejects.toThrow('Not run');
    expect(command).not.toHaveBeenCalled();

    await gate.run('view', capture);
    await expect(gate.run('current', command)).resolves.toEqual({ ran: true, value: 'browser' });
  });

  it.each([
    ['a picture', 'view' as const],
    ['a step', 'target' as const],
  ])('does not guess where to act when the front could not be read after %s', async (_, use) => {
    const { act, desktop, gate } = createComputer();
    desktop.readFrontWindow.mockResolvedValue(undefined);
    await gate.run(use, capture);
    desktop.readFrontWindow.mockResolvedValue(BROWSER);
    await wait(2500);
    const command = act();

    await expect(gate.run('current', command)).rejects.toThrow('Not run');
    expect(command).not.toHaveBeenCalled();
  });

  it('does not act on a picture from minutes ago', async () => {
    const { act, gate, switchTo } = createComputer();
    await gate.run('view', capture);
    switchTo(BROWSER);
    await wait(130_000);
    const command = act();

    await expect(gate.run('current', command)).rejects.toThrow('Not run');
    expect(command).not.toHaveBeenCalled();
  });

  it('follows the step before, not a picture taken meanwhile', async () => {
    const { act, gate } = createComputer();
    const runs = [
      gate.run('target', act(WECHAT), named(WECHAT)),
      gate.run('view', capture),
      gate.run('current', act()),
    ];
    for (let step = 0; step < 40; step += 1) await wait(100);

    await expect(Promise.all(runs)).resolves.toEqual([
      { ran: true, value: 'wechat' },
      { ran: true, value: 'picture' },
      { ran: true, value: 'wechat' },
    ]);
  });

  it('leaves the focus alone when a pop-up of its own app has opened since', async () => {
    const { act, desktop, gate, bringForward } = createComputer();
    await gate.run('target', act(WECHAT), named(WECHAT));
    bringForward(WINDOWLESS_WECHAT);
    await wait(2500);

    await expect(gate.run('current', act())).resolves.toMatchObject({ ran: true });
    expect(desktop.focusWindow).not.toHaveBeenCalled();
  });

  it.each([
    ['back to their own window', EDITOR],
    ['to another app', BROWSER],
  ])('does not follow a person who went %s while a command ran', async (_, elsewhere) => {
    const { act, front, gate, input, switchTo } = createComputer();
    const command = act(WECHAT);
    await settle(
      gate.run(
        'target',
        async () => {
          await command();
          switchTo(elsewhere);
        },
        named(WECHAT),
      ),
    );
    await wait(3500);
    const next = act();

    await expect(gate.run('current', next)).rejects.toThrow('Not run');
    expect(next).not.toHaveBeenCalled();

    // Nor does it take them away from there.
    input();
    await wait(500);
    expect(front()).toBe(elsewhere.id);
  });

  it.each([
    ['its pop-up', WINDOWLESS_WECHAT, 'wechat'],
    ['another window of its app', { ...WECHAT, id: 'history' }, undefined],
  ])(
    'gives the front back after a step in a named window that opened %s',
    async (_, shown, next) => {
      const { act, bringForward, front, gate, input } = createComputer();
      await gate.run('target', async () => bringForward(shown), { windowId: 'wechat' });
      await wait(2500);
      const run = gate.run('current', act());
      if (next) await expect(run).resolves.toMatchObject({ ran: true });
      else await expect(run).rejects.toThrow('Not run');
      await wait(1500);

      input();
      await wait(150);

      expect(front()).toBe('editor');
    },
  );

  it('gives the front back at once when its window is gone but its app came forward', async () => {
    const { act, bringForward, desktop, front, gate, input } = createComputer();
    await gate.run('target', act(WECHAT), named(WECHAT));
    await wait(3000);
    input();
    await wait(2500);
    desktop.focusWindow.mockImplementationOnce(async () => {
      bringForward(WINDOWLESS_WECHAT);
      throw new Error('NOT_FOUND');
    });

    await expect(gate.run('current', act())).rejects.toThrow('Not run');

    expect(front()).toBe('editor');
  });

  it('waits again when the person returns while its window is brought forward', async () => {
    const { act, desktop, front, gate, input } = createComputer();
    await gate.run('target', act(WECHAT), named(WECHAT));
    await wait(3000);
    input();
    await wait(2500);
    expect(front()).toBe('editor');
    const bring = desktop.focusWindow.getMockImplementation()!;
    desktop.focusWindow.mockImplementationOnce(async (window) => {
      await bring(window);
      await new Promise((resolve) => setTimeout(resolve, 1000));
      input();
    });
    const command = act();
    const run = gate.run('current', command);

    await wait(1500);
    expect(command).not.toHaveBeenCalled();
    expect(front()).toBe('editor');

    for (let step = 0; step < 20; step += 1) await wait(100);
    await expect(run).resolves.toEqual({ ran: true, value: 'wechat' });
  });

  it('waits for the window it named to show up in front', async () => {
    const { act, bringForward, front, gate, input } = createComputer();
    await settle(
      gate.run(
        'target',
        async () => {
          setTimeout(() => bringForward(WECHAT), 150);
        },
        named(WECHAT),
      ),
    );
    await wait(2500);
    await expect(gate.run('current', act())).resolves.toEqual({ ran: true, value: 'wechat' });

    await wait(1500);
    input();
    await wait(150);
    expect(front()).toBe('editor');
  });

  it('acts on the last picture when the command that waited meanwhile never ran', async () => {
    const { act, gate, input, switchTo } = createComputer();
    switchTo(WECHAT);
    await gate.run('view', capture);
    switchTo(EDITOR);
    const waiting = gate.run('target', act(BROWSER), named(BROWSER));
    await gate.run('view', capture);
    for (let second = 0; second < 31; second += 1) {
      input();
      await wait(1000);
    }
    await expect(waiting).resolves.toEqual({ ran: false });

    await wait(2500);
    await expect(gate.run('current', act())).resolves.toEqual({ ran: true, value: 'editor' });
  });

  it.each([
    ['soon', 500],
    ['long after', 10_000],
  ])('gives the front back when closed during a command that ends %s', async (_, duration) => {
    const { bringForward, front, gate } = createComputer();
    const run = gate.run(
      'target',
      async () => {
        bringForward(WECHAT);
        await new Promise((resolve) => setTimeout(resolve, duration));
      },
      named(WECHAT),
    );
    await wait(100);
    const closed = gate.close();

    await wait(duration + 100);
    await Promise.all([run, closed]);

    expect(front()).toBe('editor');
  });

  it('drops the waiting commands when it is closed, and works again afterwards', async () => {
    const { act, front, gate, input } = createComputer();
    await gate.run('target', act(WECHAT), named(WECHAT));
    input();
    const command = act(BROWSER);
    const runs = [gate.run('target', command, named(BROWSER)), gate.run('current', command)];
    const dropped = Promise.all(runs.map((run) => expect(run).rejects.toThrow('disconnected')));

    await gate.close();
    await wait(200);
    await dropped;

    expect(front()).toBe('editor');
    await wait(5000);
    expect(command).not.toHaveBeenCalled();
    await expect(gate.run('target', act(WECHAT), named(WECHAT))).resolves.toEqual({
      ran: true,
      value: 'wechat',
    });
  });

  it('gives the front back after a failed command too', async () => {
    const { act, front, gate, input } = createComputer();
    const fail = act(WECHAT);
    await expect(
      gate.run(
        'target',
        async () => {
          await fail();
          throw new Error('timed out');
        },
        named(WECHAT),
      ),
    ).rejects.toThrow('timed out');
    await wait(2000);

    input();
    await wait(150);

    expect(front()).toBe('editor');
  });
});
