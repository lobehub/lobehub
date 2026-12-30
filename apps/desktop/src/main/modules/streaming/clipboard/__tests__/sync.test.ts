import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ClipboardClient, ClipboardServer } from '../endpoints';
import { PasteHold } from '../pasteHold';
import { PublisherClipboardSync, type SyncPasteboard, ViewerClipboardSync } from '../sync';
import { CLIPBOARD_MAX_BYTES, type ClipboardContent, type ClipboardWire } from '../transfer';

const text = (value: string): ClipboardContent => ({
  bytes: new TextEncoder().encode(value),
  mime: 'text/plain',
});

/** A Mac's clipboard: `copy` is its user (or any app there) copying something. */
const createMac = () => {
  let content: ClipboardContent | undefined;
  let count = 0;
  const mac = {
    copy: (value: ClipboardContent | string) => {
      content = typeof value === 'string' ? text(value) : value;
      count++;
    },
    pasteboard: {
      changeCount: () => count,
      read: vi.fn(() => content),
      readsSilently: (): boolean => mac.readsSilently,
      write: (value) => {
        content = value;
        count++;
      },
    } satisfies SyncPasteboard,
    readsSilently: true,
    readForPaste: () => content,
    text: () => content && new TextDecoder().decode(content.bytes),
  };
  return mac;
};

/** Two Macs joined by the reliable, ordered clipboard channel; `settle` delivers what is on it. */
const connect = ({ outdated = false } = {}) => {
  const here = createMac();
  const there = createMac();
  const toThere: ClipboardWire[] = [];
  const toHere: ClipboardWire[] = [];
  const failures: Array<[reason: string, message?: string]> = [];
  const state = { desktopShown: true };

  const server = new ClipboardServer({
    backend: () => ({
      read: async () => undefined,
      write: async (content) => there.pasteboard.write(content),
    }),
    send: (wire) => toHere.push(wire),
    sync: outdated
      ? undefined
      : new PublisherClipboardSync({
          allowed: () => state.desktopShown,
          pasteboard: there.pasteboard,
          send: (wire) => toHere.push(wire),
        }),
  });
  const client = new ClipboardClient({
    onSynced: (content, visit) => viewer.receive(content, visit),
    send: (wire) => toThere.push(wire),
  });
  const viewer = new ViewerClipboardSync({
    client,
    onFailed: (reason, message) => failures.push(message ? [reason, message] : [reason]),
    pasteboard: here.pasteboard,
    readForPaste: here.readForPaste,
  });

  const deliverThere = async () => {
    for (const wire of toThere.splice(0)) await server.onMessage(wire);
  };
  const settle = async () => {
    while (toThere.length > 0 || toHere.length > 0) {
      await deliverThere();
      for (const wire of toHere.splice(0)) client.onMessage(wire);
    }
    await vi.advanceTimersByTimeAsync(0);
  };
  return {
    client,
    /** Hands the streamed Mac what was sent to it, keeping its answers on their way. */
    deliverThere,
    enter: async () => {
      viewer.setActive(true);
      await settle();
    },
    failures,
    here,
    leave: async () => {
      viewer.setActive(false);
      await settle();
    },
    server,
    settle,
    state,
    there,
    toHere,
    viewer,
    /** Long enough for the streamed Mac to notice something copied there. */
    wait: async () => {
      await vi.advanceTimersByTimeAsync(300);
      await settle();
    },
  };
};

describe('clipboard sync', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('brings what was copied here along on entering, once', async () => {
    const { enter, here, leave, there } = connect();
    here.copy('from here');
    await enter();
    expect(there.text()).toBe('from here');

    await leave();
    there.copy('newer, copied there');
    await enter();
    expect(there.text()).toBe('newer, copied there');
  });

  it('brings what is copied there back here, and does not send it there again', async () => {
    const { enter, here, leave, there, wait } = connect();
    await enter();
    there.copy('from there');
    await wait();
    expect(here.text()).toBe('from there');

    await leave();
    const changesThere = there.pasteboard.changeCount();
    await enter();
    await wait();
    expect(there.pasteboard.changeCount()).toBe(changesThere);
  });

  it('does not send back what it just put there', async () => {
    const { enter, here, wait } = connect();
    here.copy('from here');
    await enter();
    const changesHere = here.pasteboard.changeCount();
    await wait();
    expect(here.pasteboard.changeCount()).toBe(changesHere);
  });

  it('catches something copied there right before leaving', async () => {
    const { enter, here, leave, there } = connect();
    await enter();
    there.copy('last second');
    await leave();
    expect(here.text()).toBe('last second');
  });

  it('leaves this clipboard alone for what is copied there while away', async () => {
    const { enter, here, leave, there, wait } = connect();
    there.copy('before entering');
    await enter();
    await wait();
    expect(here.text()).toBeUndefined();

    await leave();
    there.copy('while away');
    await wait();
    await enter();
    await leave();
    expect(here.text()).toBeUndefined();
  });

  it('keeps something copied here after leaving over a late arrival', async () => {
    const { deliverThere, enter, here, settle, there, viewer } = connect();
    await enter();
    there.copy('slow');
    viewer.setActive(false);
    await deliverThere();
    here.copy('copied since');
    await settle();
    expect(here.text()).toBe('copied since');
  });

  it('keeps something copied here while away over a late arrival after coming back', async () => {
    const { deliverThere, enter, here, settle, there, viewer } = connect();
    await enter();
    there.copy('slow');
    viewer.setActive(false);
    await deliverThere();
    here.copy('copied while away');
    viewer.setActive(true);
    await settle();
    expect(here.text()).toBe('copied while away');
    expect(there.text()).toBe('copied while away');
  });

  it('still takes a late arrival after coming back when nothing was copied here', async () => {
    const { deliverThere, enter, here, settle, there, viewer } = connect();
    await enter();
    there.copy('slow');
    viewer.setActive(false);
    await deliverThere();
    viewer.setActive(true);
    await settle();
    expect(here.text()).toBe('slow');
  });

  it('refuses what the streamed Mac sends on its own account', async () => {
    const { client, enter, failures, here, leave } = connect();
    const push = (visit: number) => {
      const header = { id: 1, mime: 'text/plain', size: 7, t: 'data', visit };
      client.onMessage(JSON.stringify(header));
      client.onMessage(Buffer.from('planted'));
      client.onMessage(JSON.stringify({ id: 2, t: 'too-large', visit }));
    };
    here.copy('mine');
    // Sync was never switched on here.
    push(0);
    push(1);
    expect(here.text()).toBe('mine');

    // It was, but the visit is over and the streamed Mac has said so.
    await enter();
    await leave();
    push(1);
    // A visit that has not happened.
    push(2);
    expect(here.text()).toBe('mine');
    expect(failures).toEqual([]);
  });

  it('touches the clipboard of the streamed Mac only while its desktop is shown', async () => {
    const { enter, failures, here, state, there, wait } = connect();
    state.desktopShown = false;
    here.copy('from here');
    await enter();
    expect(there.text()).toBeUndefined();
    expect(failures).toEqual([['failed', 'Only the clipboard of a desktop is synced.']]);

    there.copy('private');
    await wait();
    state.desktopShown = true;
    await wait();
    expect(here.text()).toBe('from here');
    expect(there.pasteboard.read).not.toHaveBeenCalled();
  });

  it('says so when either side copied more than 10 MB, and carries nothing', async () => {
    const { enter, failures, here, there, wait } = connect();
    const huge: ClipboardContent = {
      bytes: new Uint8Array(CLIPBOARD_MAX_BYTES + 1),
      mime: 'image/png',
    };
    here.copy(huge);
    await enter();
    expect(there.pasteboard.changeCount()).toBe(0);
    expect(failures).toEqual([['too-large']]);

    here.copy('mine');
    there.copy(huge);
    await wait();
    expect(here.text()).toBe('mine');
    expect(failures).toEqual([['too-large'], ['too-large']]);
  });

  it('still sends to a Mac that predates sync, and says once that nothing comes back', async () => {
    const { enter, failures, here, leave, there } = connect({ outdated: true });
    here.copy('from here');
    await enter();
    expect(there.text()).toBe('from here');
    await vi.advanceTimersByTimeAsync(10_000);
    await leave();
    await enter();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(failures).toEqual([['outdated']]);
  });

  it('offers contents again on the next entry when they were not delivered', async () => {
    const { enter, here, leave, state, there } = connect();
    state.desktopShown = false;
    here.copy('from here');
    await enter();
    await leave();
    state.desktopShown = true;
    await enter();
    expect(there.text()).toBe('from here');
  });

  it('never reads a clipboard macOS would ask about, on either side', async () => {
    const { enter, failures, here, there, wait } = connect();
    here.readsSilently = false;
    there.readsSilently = false;
    here.copy('from here');
    await enter();
    there.copy('from there');
    await wait();
    expect(here.pasteboard.read).not.toHaveBeenCalled();
    expect(there.pasteboard.read).not.toHaveBeenCalled();
    expect(failures).toHaveLength(1);
    expect(failures[0][0]).toBe('failed');
  });

  it('stops looking once the session is closed', async () => {
    const { enter, server, there, toHere } = connect();
    await enter();
    server.close();
    there.copy('after the end');
    await vi.advanceTimersByTimeAsync(1000);
    expect(toHere).toEqual([]);
  });

  it('has a delivery under way until the streamed Mac has it', async () => {
    const { here, settle, viewer } = connect();
    here.copy('from here');
    viewer.setActive(true);
    expect(viewer.delivery).toBeInstanceOf(Promise);
    await settle();
    expect(viewer.delivery).toBeUndefined();
  });

  it('delivers dictation copied while already in the stream before forwarding ⌘V', async () => {
    const { enter, here, settle, there, viewer } = connect();
    here.copy('old clipboard');
    await enter();
    const pasted: Array<string | undefined> = [];
    const hold = new PasteHold({
      delivery: () => viewer.delivery,
      preparePaste: () => viewer.preparePaste(),
      send: (input) => {
        if (input.t === 'key' && input.code === 'KeyV' && input.phase === 'down')
          pasted.push(there.text());
      },
    });

    here.copy('你好，来自本机 Typeless。');
    // A temporary dictation pasteboard is deliberately excluded from background sync.
    here.pasteboard.read.mockReturnValue(undefined);
    hold.push({ code: 'MetaLeft', phase: 'down', t: 'key' });
    hold.push({ code: 'KeyV', phase: 'down', t: 'key' });
    hold.push({ code: 'KeyV', phase: 'up', t: 'key' });
    hold.push({ code: 'MetaLeft', phase: 'up', t: 'key' });
    // Typeless can restore the local clipboard before the remote Mac answers.
    here.copy('old clipboard');
    expect(pasted).toEqual([]);
    await settle();
    expect(pasted).toEqual(['你好，来自本机 Typeless。']);
    expect(here.text()).toBe('old clipboard');
  });

  it('keeps explicit paste local when sync is off and respects clipboard read permission', async () => {
    const { enter, failures, here, there, viewer } = connect();
    here.copy('private');
    expect(viewer.preparePaste()).toBeUndefined();
    await enter();
    here.copy('new dictation');
    here.readsSilently = false;
    await expect(viewer.preparePaste()?.()).rejects.toThrow('does not let LobeHub read');
    expect(there.text()).toBe('private');
    expect(failures).toHaveLength(1);
  });

  it('refuses an overlapping clipboard write and accepts a retry once the first paste finishes', async () => {
    const { enter, here, settle, there, viewer } = connect();
    await enter();
    const pasted: Array<string | undefined> = [];
    const hold = new PasteHold({
      delivery: () => viewer.delivery,
      preparePaste: () => viewer.preparePaste(),
      send: (input) => {
        if (input.t === 'key' && input.code === 'KeyV' && input.phase === 'down')
          pasted.push(there.text());
      },
    });
    for (const value of ['第一段', '第二段']) {
      here.copy(value);
      hold.push({ code: 'MetaLeft', phase: 'down', t: 'key' });
      hold.push({ code: 'KeyV', phase: 'down', t: 'key' });
      hold.push({ code: 'KeyV', phase: 'up', t: 'key' });
      hold.push({ code: 'MetaLeft', phase: 'up', t: 'key' });
    }
    here.copy('restored');
    await settle();
    expect(pasted).toEqual(['第一段']);
    here.copy('第二段');
    hold.push({ code: 'MetaLeft', phase: 'down', t: 'key' });
    hold.push({ code: 'KeyV', phase: 'down', t: 'key' });
    hold.push({ code: 'KeyV', phase: 'up', t: 'key' });
    hold.push({ code: 'MetaLeft', phase: 'up', t: 'key' });
    await settle();
    expect(pasted).toEqual(['第一段', '第二段']);
  });

  it('keeps a fast remote copy and paste ahead of the next clipboard sync poll', async () => {
    const { enter, here, there, viewer, wait } = connect();
    here.copy('old local contents');
    await enter();
    there.copy('fresh remote copy');
    expect(viewer.preparePaste()).toBeUndefined();
    expect(there.text()).toBe('fresh remote copy');
    await wait();
    expect(here.text()).toBe('fresh remote copy');
    expect(viewer.preparePaste()).toBeUndefined();
  });

  it('uses the remote clipboard when the local clipboard is empty', async () => {
    const { enter, there, viewer } = connect();
    await enter();
    there.copy('fresh remote copy');
    expect(viewer.preparePaste()).toBeUndefined();
    expect(there.text()).toBe('fresh remote copy');
  });

  it('rejects explicit paste when the streamed desktop cannot accept the clipboard', async () => {
    const { enter, here, settle, state, viewer } = connect();
    await enter();
    here.copy('dictation');
    state.desktopShown = false;
    const paste = viewer.preparePaste()?.();
    const rejected = expect(paste).rejects.toThrow('Only the clipboard of a desktop is synced');
    await settle();
    await rejected;
  });
});
