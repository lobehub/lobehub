import type { ControlMessage, StreamSource } from '@lobechat/electron-client-ipc/streaming';
import { describe, expect, it, vi } from 'vitest';

import type { SimulatorEntry } from '../simulators';
import { type ActiveSource, SourceError, SourceManager } from '../sourceManager';

const sim = (udid: string, state: SimulatorEntry['state']): SimulatorEntry => ({
  name: `iPhone ${udid}`,
  runtime: 'iOS 27.2',
  state,
  udid,
});

const deferred = () => {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, reject, resolve };
};

const setup = (simulators: SimulatorEntry[]) => {
  const sent: ControlMessage[] = [];
  const opened: string[] = [];
  const closed: string[] = [];
  const boots = new Map<string, { done: ReturnType<typeof deferred>; signal: AbortSignal }>();
  const manager = new SourceManager({
    authorize: async () => true,
    boot: (udid, signal) => {
      const done = deferred();
      boots.set(udid, { done, signal });
      return done.promise;
    },
    display: () => ({ available: false }),
    listSimulators: async () => simulators,
    open: (source: StreamSource) => {
      const id = source.kind === 'simulator' ? source.udid : 'display';
      opened.push(id);
      return { close: () => closed.push(id) };
    },
    sendControl: (message) => sent.push(message),
  });
  return { boots, closed, manager, opened, sent };
};

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('SourceManager', () => {
  it('opens a booted Simulator at once, without boot progress', async () => {
    const { manager, opened, sent } = setup([sim('A', 'booted')]);
    await manager.select({ kind: 'simulator', udid: 'A' });
    expect(opened).toEqual(['A']);
    expect(sent).toEqual([]);
  });

  it('boots a shut-down Simulator first, reporting progress, then refreshes the list', async () => {
    const simulators = [sim('A', 'shutdown')];
    const { boots, manager, opened, sent } = setup(simulators);
    const selecting = manager.select({ kind: 'simulator', udid: 'A' });
    await flush();
    expect(sent).toEqual([{ state: 'booting', type: 'boot-progress', udid: 'A' }]);
    expect(opened).toEqual([]);

    simulators[0] = sim('A', 'booted');
    boots.get('A')!.done.resolve();
    await selecting;
    expect(sent.slice(1)).toEqual([
      { state: 'booted', type: 'boot-progress', udid: 'A' },
      expect.objectContaining({ simulators: [simulators[0]], type: 'sources' }),
    ]);
    expect(opened).toEqual(['A']);
  });

  it('reports a failed boot and opens nothing', async () => {
    const { boots, manager, opened, sent } = setup([sim('A', 'shutdown')]);
    const selecting = manager.select({ kind: 'simulator', udid: 'A' });
    await flush();
    boots.get('A')!.done.reject(new Error('Unable to boot: runtime missing'));
    await selecting;
    expect(sent.slice(1)).toEqual([
      { state: 'failed', type: 'boot-progress', udid: 'A' },
      { code: 'boot_failed', message: 'Unable to boot: runtime missing', type: 'error' },
    ]);
    expect(opened).toEqual([]);
  });

  it('abandons a boot that a newer selection replaced', async () => {
    const { boots, manager, opened } = setup([sim('A', 'shutdown'), sim('B', 'booted')]);
    const first = manager.select({ kind: 'simulator', udid: 'A' });
    await flush();
    await manager.select({ kind: 'simulator', udid: 'B' });
    expect(boots.get('A')!.signal.aborted).toBe(true);

    boots.get('A')!.done.resolve();
    await first;
    expect(opened).toEqual(['B']);
  });

  it('closes the current source before opening the next', async () => {
    const { closed, manager, opened } = setup([sim('A', 'booted'), sim('B', 'booted')]);
    await manager.select({ kind: 'simulator', udid: 'A' });
    await manager.select({ kind: 'simulator', udid: 'B' });
    expect(opened).toEqual(['A', 'B']);
    expect(closed).toEqual(['A']);

    manager.close();
    expect(closed).toEqual(['A', 'B']);
  });

  it('releases a source that stopped by itself, unless another one has replaced it', async () => {
    const handles: ActiveSource[] = [];
    const closed: string[] = [];
    const manager = new SourceManager({
      authorize: async () => true,
      boot: async () => {},
      display: () => ({ available: true }),
      listSimulators: async () => [sim('A', 'booted')],
      open: (source: StreamSource) => {
        const id = source.kind === 'simulator' ? source.udid : 'display';
        const handle = { close: () => closed.push(id) };
        handles.push(handle);
        return handle;
      },
      sendControl: () => {},
    });
    await manager.select({ kind: 'display' });
    await manager.select({ kind: 'simulator', udid: 'A' });
    manager.release(handles[0]);
    expect(closed).toEqual(['display']);

    manager.release(handles[1]);
    expect(closed).toEqual(['display', 'A']);
    manager.close();
    expect(closed).toEqual(['display', 'A']);
  });

  it('reports a Simulator that is not on this Mac, and one that fails to open', async () => {
    const { manager, sent } = setup([sim('A', 'booted')]);
    await manager.select({ kind: 'simulator', udid: 'missing' });
    expect(sent).toEqual([
      {
        code: 'source_unavailable',
        message: 'Simulator missing is not on this Mac.',
        type: 'error',
      },
    ]);

    const failing = new SourceManager({
      authorize: async () => true,
      boot: async () => {},
      display: () => ({ available: false }),
      listSimulators: async () => [sim('A', 'booted')],
      open: () => {
        throw new Error('CoreSimulator is not available');
      },
      sendControl: (message) => sent.push(message),
    });
    await failing.select({ kind: 'simulator', udid: 'A' });
    expect(sent.at(-1)).toEqual({
      code: 'source_unavailable',
      message: 'CoreSimulator is not available',
      type: 'error',
    });
  });

  it('keeps streaming the current source while the desktop awaits consent, and after a refusal', async () => {
    const sent: ControlMessage[] = [];
    const opened: string[] = [];
    const closed: string[] = [];
    const consent = { answer: (_allowed: boolean) => {} };
    const manager = new SourceManager({
      authorize: (source) =>
        source.kind === 'display'
          ? new Promise<boolean>((resolve) => (consent.answer = resolve))
          : Promise.resolve(true),
      boot: async () => {},
      display: () => ({ available: true }),
      listSimulators: async () => [sim('A', 'booted')],
      open: (source, entry) => {
        const id = source.kind === 'simulator' ? `${source.udid}:${entry?.name}` : 'display';
        opened.push(id);
        return { close: () => closed.push(id) };
      },
      sendControl: (message) => sent.push(message),
    });
    await manager.select({ kind: 'simulator', udid: 'A' });

    const refused = manager.select({ kind: 'display' });
    await flush();
    expect(closed).toEqual([]);
    consent.answer(false);
    await refused;
    expect(closed).toEqual([]);
    expect(sent.at(-1)).toMatchObject({ code: 'consent_denied', type: 'error' });

    const allowed = manager.select({ kind: 'display' });
    await flush();
    consent.answer(true);
    await allowed;
    expect(opened).toEqual(['A:iPhone A', 'display']);
    expect(closed).toEqual(['A:iPhone A']);
  });

  it('drops a consent answer that arrives after another selection', async () => {
    const consent = { answer: (_allowed: boolean) => {} };
    const opened: string[] = [];
    const manager = new SourceManager({
      authorize: (source) =>
        source.kind === 'display'
          ? new Promise<boolean>((resolve) => (consent.answer = resolve))
          : Promise.resolve(true),
      boot: async () => {},
      display: () => ({ available: true }),
      listSimulators: async () => [sim('A', 'booted')],
      open: (source) => {
        opened.push(source.kind);
        return { close: () => {} };
      },
      sendControl: () => {},
    });
    const waiting = manager.select({ kind: 'display' });
    await flush();
    await manager.select({ kind: 'simulator', udid: 'A' });
    consent.answer(true);
    await waiting;
    expect(opened).toEqual(['simulator']);
  });

  it('opens the display without listing Simulators, passing a coded failure through', async () => {
    const sent: ControlMessage[] = [];
    const listSimulators = vi.fn(async () => []);
    const manager = new SourceManager({
      authorize: async () => true,
      boot: async () => {},
      display: () => ({ available: true }),
      listSimulators,
      open: () => {
        throw new SourceError('screen_recording_denied', 'Screen Recording is off');
      },
      sendControl: (message) => sent.push(message),
    });
    await manager.select({ kind: 'display' });
    expect(listSimulators).not.toHaveBeenCalled();
    expect(sent).toEqual([
      { code: 'screen_recording_denied', message: 'Screen Recording is off', type: 'error' },
    ]);
  });

  describe('Android phones', () => {
    const phone = (serial: string, state: 'device' | 'unauthorized' | 'offline' = 'device') => ({
      model: `Phone ${serial}`,
      serial,
      state,
    });

    const androidSetup = (
      phones: ReturnType<typeof phone>[],
      open: (
        source: StreamSource,
        entry: SimulatorEntry | undefined,
        signal: AbortSignal,
      ) => ActiveSource | Promise<ActiveSource>,
    ) => {
      const sent: ControlMessage[] = [];
      const manager = new SourceManager({
        authorize: async () => true,
        boot: async () => {},
        display: () => ({ available: true }),
        listAndroid: async () => phones,
        listSimulators: async () => [],
        open,
        sendControl: (message) => sent.push(message),
      });
      return { manager, sent };
    };

    it('lists phones next to the Simulators', async () => {
      const { manager, sent } = androidSetup([phone('P1')], () => ({ close: () => {} }));
      await manager.sendSources();
      expect(sent).toEqual([
        {
          android: [phone('P1')],
          display: { available: true },
          quality: true,
          scale: true,
          simulators: [],
          type: 'sources',
        },
      ]);
    });

    it("tells the viewer the publisher's platform, so a Mac viewer rewrites ⌘ for Windows", async () => {
      const sent: ControlMessage[] = [];
      const manager = new SourceManager({
        authorize: async () => true,
        boot: async () => {},
        display: () => ({ available: true }),
        listSimulators: async () => [],
        open: () => ({ close: () => {} }),
        platform: 'win32',
        sendControl: (message) => sent.push(message),
      });
      await manager.sendSources();
      expect(sent[0]).toMatchObject({ platform: 'win32', simulators: [], type: 'sources' });
    });

    it('says why phones are missing when adb is not there', async () => {
      const sent: ControlMessage[] = [];
      const manager = new SourceManager({
        authorize: async () => true,
        boot: async () => {},
        display: () => ({ available: true }),
        listAndroid: async () => {
          throw new SourceError('adb_missing', 'adb was not found');
        },
        listSimulators: async () => [],
        open: () => ({ close: () => {} }),
        sendControl: (message) => sent.push(message),
      });
      await manager.sendSources();
      expect(sent[0]).toMatchObject({ android: [], androidUnavailableReason: 'adb was not found' });
    });

    it('does not open a phone that has not allowed USB debugging', async () => {
      const open = vi.fn(() => ({ close: () => {} }));
      const { manager, sent } = androidSetup([phone('P1', 'unauthorized')], open);
      await manager.select({ kind: 'android', serial: 'P1' });
      expect(open).not.toHaveBeenCalled();
      expect(sent).toEqual([
        expect.objectContaining({ code: 'source_unavailable', type: 'error' }),
      ]);
    });

    it('tells an async open that it was superseded, so it never becomes current', async () => {
      const signals: AbortSignal[] = [];
      const { manager } = androidSetup([phone('P1')], (_source, _entry, signal) => {
        signals.push(signal);
        return new Promise<ActiveSource>(() => {});
      });
      void manager.select({ kind: 'android', serial: 'P1' });
      await flush();
      expect(signals[0].aborted).toBe(false);
      void manager.select({ kind: 'display' });
      await flush();
      expect(signals[0].aborted).toBe(true);
      expect(signals[1].aborted).toBe(false);
      manager.close();
      expect(signals[1].aborted).toBe(true);
    });

    it('resends the sources when a phone changes state, and only then', async () => {
      vi.useFakeTimers();
      try {
        const phones = [phone('P1', 'unauthorized')];
        const sent: ControlMessage[] = [];
        const manager = new SourceManager({
          authorize: async () => true,
          boot: async () => {},
          display: () => ({ available: true }),
          listAndroid: async () => phones.map((entry) => ({ ...entry })),
          listSimulators: async () => [],
          open: () => ({ close: () => {} }),
          sendControl: (message) => sent.push(message),
        });
        await manager.sendSources();
        manager.watchPhones(1000);
        await vi.advanceTimersByTimeAsync(1000);
        expect(sent).toHaveLength(1);
        phones[0].state = 'device';
        await vi.advanceTimersByTimeAsync(1000);
        expect(sent).toHaveLength(2);
        expect(sent[1]).toMatchObject({ android: [{ serial: 'P1', state: 'device' }] });
        manager.close();
        phones.push(phone('P2'));
        await vi.advanceTimersByTimeAsync(5000);
        expect(sent).toHaveLength(2);
      } finally {
        vi.useRealTimers();
      }
    });

    it('closes a phone that finished opening after a newer selection', async () => {
      const closed: string[] = [];
      let finish!: (source: ActiveSource) => void;
      const { manager } = androidSetup([phone('P1')], (source) =>
        source.kind === 'android'
          ? new Promise<ActiveSource>((resolve) => (finish = resolve))
          : { close: () => closed.push('display') },
      );
      const opening = manager.select({ kind: 'android', serial: 'P1' });
      await flush();
      await manager.select({ kind: 'display' });
      finish({ close: () => closed.push('P1') });
      await opening;
      expect(closed).toEqual(['P1']);
    });
  });
});
