import { STREAM_VIEWER_PORT_CHANNEL } from '@lobechat/electron-client-ipc/streaming';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { KeyboardKind, ModifierMode } from './keyMapping';
import { ViewerClient } from './ViewerClient';

describe('ViewerClient keys between a Mac and a PC', () => {
  let host: MessagePort;
  let detach: (() => void) | undefined;

  afterEach(() => {
    detach?.();
    host.close();
    vi.unstubAllGlobals();
  });

  /** A viewer attached to a canvas, with the publisher's `sources` already received. */
  const open = async (keyboard: KeyboardKind, platform?: string, stored?: ModifierMode) => {
    vi.stubGlobal('VideoDecoder', { isConfigSupported: async () => ({ supported: false }) });
    const channel = new MessageChannel();
    host = channel.port1;
    const keys: string[] = [];
    host.onmessage = ({ data }) => {
      if (data.type === 'input' && data.input.t === 'key')
        keys.push(`${data.input.code}:${data.input.phase}`);
    };
    const written: ModifierMode[] = [];
    const client = new ViewerClient({
      keyboard,
      modifierMode: stored
        ? { read: () => stored, write: (mode) => void written.push(mode) }
        : undefined,
      onClipboardNotice: () => {},
      probe: false,
      simulatorsOnly: true,
      viewerName: 'laptop',
    });
    client.connect();
    window.dispatchEvent(
      new MessageEvent('message', { data: STREAM_VIEWER_PORT_CHANNEL, ports: [channel.port2] }),
    );
    detach = client.attachCanvas(document.createElement('canvas'));
    host.postMessage({
      message: { display: { available: true }, platform, simulators: [], type: 'sources' },
      type: 'control',
    });
    await vi.waitFor(() => expect(client.getSnapshot().sources).toBeDefined());
    return { client, keys, written };
  };

  /**
   * Key events as a browser sends them: `metaKey` / `ctrlKey` follow the modifier after the event,
   * and `capsLock` is what `getModifierState('CapsLock')` says (happy-dom does not read it from the
   * event's init).
   */
  const type = (
    ...events: Array<[type: 'keydown' | 'keyup', code: string, capsLock?: boolean]>
  ) => {
    let metaKey = false;
    let ctrlKey = false;
    for (const [type, code, capsLock = false] of events) {
      if (code.startsWith('Meta')) metaKey = type === 'keydown';
      if (code.startsWith('Control')) ctrlKey = type === 'keydown';
      const event = new KeyboardEvent(type, { bubbles: true, code, ctrlKey, metaKey });
      event.getModifierState = (name) => (name === 'CapsLock' ? capsLock : false);
      document.body.dispatchEvent(event);
    }
  };

  it('sends ⌘C from a Mac as Ctrl+C to a Windows publisher', async () => {
    const { keys } = await open('mac', 'win32');
    type(['keydown', 'MetaLeft'], ['keydown', 'KeyC'], ['keyup', 'KeyC'], ['keyup', 'MetaLeft']);
    await vi.waitFor(() => expect(keys).toHaveLength(4));
    expect(keys).toEqual(['ControlRight:down', 'KeyC:down', 'KeyC:up', 'ControlRight:up']);
  });

  it('sends ⌘ as the Windows key once the person chose it, and keeps the choice', async () => {
    const { client, keys, written } = await open('mac', 'win32', 'translate');
    expect(client.getSnapshot().modifierMode).toBe('translate');
    client.setModifierMode('keep');
    expect(client.getSnapshot().modifierMode).toBe('keep');
    expect(written).toEqual(['keep']);
    type(['keydown', 'MetaLeft'], ['keyup', 'MetaLeft']);
    await vi.waitFor(() => expect(keys).toHaveLength(2));
    expect(keys).toEqual(['MetaLeft:down', 'MetaLeft:up']);
  });

  it('lets go of the Ctrl that ⌘ holds when the choice changes while it is down', async () => {
    const { client, keys } = await open('mac', 'win32');
    type(['keydown', 'MetaLeft']);
    client.setModifierMode('keep');
    await vi.waitFor(() => expect(keys).toEqual(['ControlRight:down', 'ControlRight:up']));
  });

  it("presses the PC's Caps Lock when the Mac's turns on or off", async () => {
    const { keys } = await open('mac', 'win32');
    type(['keydown', 'CapsLock', true], ['keyup', 'CapsLock', false]);
    await vi.waitFor(() => expect(keys).toHaveLength(4));
    expect(keys).toEqual(['CapsLock:down', 'CapsLock:up', 'CapsLock:down', 'CapsLock:up']);
  });

  it('sends ⌘ as it is to a Mac, including a publisher that predates the platform field', async () => {
    const { keys } = await open('mac');
    type(['keydown', 'MetaLeft'], ['keyup', 'MetaLeft']);
    await vi.waitFor(() => expect(keys).toHaveLength(2));
    expect(keys).toEqual(['MetaLeft:down', 'MetaLeft:up']);
  });

  it('sends the Windows key as it is from a PC to a PC', async () => {
    const { keys } = await open('windows', 'win32');
    type(['keydown', 'MetaLeft'], ['keyup', 'MetaLeft']);
    await vi.waitFor(() => expect(keys).toHaveLength(2));
    expect(keys).toEqual(['MetaLeft:down', 'MetaLeft:up']);
  });

  it('sends Ctrl+C from a PC as ⌘C to a Mac', async () => {
    const { keys } = await open('windows', 'darwin');
    type(
      ['keydown', 'ControlLeft'],
      ['keydown', 'KeyC'],
      ['keyup', 'KeyC'],
      ['keyup', 'ControlLeft'],
    );
    await vi.waitFor(() => expect(keys).toHaveLength(4));
    expect(keys).toEqual(['MetaLeft:down', 'KeyC:down', 'KeyC:up', 'MetaLeft:up']);
  });
});
