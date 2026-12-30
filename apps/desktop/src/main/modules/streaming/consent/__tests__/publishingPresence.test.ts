import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { type PresenceMenuItem, PublishingPresence } from '../publishingPresence';

const setup = () => {
  const trays: Array<{ destroyed: boolean; menu: PresenceMenuItem[]; title: string }> = [];
  const power = { start: vi.fn(() => 7), stop: vi.fn() };
  const onDisconnect = vi.fn();
  const presence = new PublishingPresence({
    createTray: () => {
      const tray = { destroyed: false, menu: [] as PresenceMenuItem[], title: '' };
      trays.push(tray);
      return {
        destroy: () => (tray.destroyed = true),
        setMenu: (items) => (tray.menu = items),
        setTitle: (title) => (tray.title = title),
      };
    },
    labels: {
      disconnect: (viewer) => `Disconnect ${viewer}`,
      display: 'Desktop',
      guest: (viewer, access) => `${viewer} (${access})`,
      title: 'Streaming',
      viewing: (viewer, source, minutes) => `${viewer} · ${source ?? 'choosing'} · ${minutes} min`,
    },
    now: () => Date.now(),
    onDisconnect,
    power,
  });
  return { onDisconnect, power, presence, trays };
};

const labels = (items: PresenceMenuItem[]) =>
  items.map((item) => (item.type === 'separator' ? '---' : item.label));

describe('PublishingPresence', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
  });
  afterEach(() => vi.useRealTimers());

  it('says what a guest may do, and disconnects them by name', () => {
    const { presence, trays } = setup();
    presence.update([
      {
        guest: 'view',
        id: 's1',
        source: { kind: 'display' },
        startedAt: 0,
        viewerName: 'Mia',
      },
    ]);
    expect(labels(trays[0].menu)).toEqual(['Mia (view) · Desktop · 0 min', 'Disconnect Mia']);
  });

  it('shows each viewer and its source while streaming, and keeps the Mac awake', () => {
    const { power, presence, trays } = setup();
    presence.update([{ id: 's1', startedAt: 0, viewerName: 'MacBook Air' }]);
    expect(trays).toHaveLength(1);
    expect(trays[0].title).toBe('Streaming');
    expect(power.start).toHaveBeenCalledTimes(1);
    expect(labels(trays[0].menu)).toEqual([
      'MacBook Air · choosing · 0 min',
      'Disconnect MacBook Air',
    ]);

    presence.update([
      { id: 's1', source: { kind: 'display' }, startedAt: 0, viewerName: 'MacBook Air' },
      {
        id: 's2',
        source: { kind: 'simulator', name: 'iPhone 17 Pro' },
        startedAt: 0,
        viewerName: 'PC',
      },
    ]);
    expect(trays).toHaveLength(1);
    expect(power.start).toHaveBeenCalledTimes(1);
    expect(labels(trays[0].menu)).toEqual([
      'MacBook Air · Desktop · 0 min',
      'Disconnect MacBook Air',
      '---',
      'PC · iPhone 17 Pro · 0 min',
      'Disconnect PC',
    ]);
  });

  it('keeps the durations current', () => {
    const { presence, trays } = setup();
    presence.update([{ id: 's1', source: { kind: 'display' }, startedAt: 0, viewerName: 'Air' }]);
    vi.advanceTimersByTime(5 * 60_000);
    expect(labels(trays[0].menu)[0]).toBe('Air · Desktop · 5 min');
  });

  it('disconnects the session its menu item belongs to', () => {
    const { onDisconnect, presence, trays } = setup();
    presence.update([{ id: 's1', startedAt: 0, viewerName: 'Air' }]);
    const action = trays[0].menu.find((item) => item.type === 'action');
    if (action?.type === 'action') action.onClick();
    expect(onDisconnect).toHaveBeenCalledWith('s1');
  });

  it('removes the item and lets the Mac sleep once the last session ends', () => {
    const { power, presence, trays } = setup();
    presence.update([{ id: 's1', startedAt: 0, viewerName: 'Air' }]);
    presence.update([]);
    expect(trays[0].destroyed).toBe(true);
    expect(power.stop).toHaveBeenCalledWith(7);

    presence.update([]);
    expect(power.stop).toHaveBeenCalledTimes(1);
    presence.update([{ id: 's2', startedAt: 0, viewerName: 'Air' }]);
    expect(trays).toHaveLength(2);
  });
});
