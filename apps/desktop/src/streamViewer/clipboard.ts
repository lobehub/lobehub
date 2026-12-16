// The two manual clipboard buttons: send this device's clipboard to what is streamed, or fetch
// its clipboard here. Nothing syncs on its own.
import type {
  ClipboardMime,
  HostToViewerMessage,
  ViewerToHostMessage,
} from '../common/streaming/viewerPort';

interface LocalClipboard {
  data: ArrayBuffer;
  mime: ClipboardMime;
}

/** An image first, as the publisher reads its own clipboard; else text. */
const readLocal = async (): Promise<LocalClipboard | undefined> => {
  const items = await navigator.clipboard.read();
  for (const mime of ['image/png', 'text/plain'] as const) {
    const item = items.find((candidate) => candidate.types.includes(mime));
    if (item) return { data: await (await item.getType(mime)).arrayBuffer(), mime };
  }
  return undefined;
};

const writeLocal = async ({ data, mime }: LocalClipboard) => {
  if (mime === 'text/plain') await navigator.clipboard.writeText(new TextDecoder().decode(data));
  else
    await navigator.clipboard.write([
      new ClipboardItem({ [mime]: new Blob([data], { type: mime }) }),
    ]);
};

export const setUpClipboardButtons = (deps: {
  fetchButton: HTMLButtonElement;
  send: (message: ViewerToHostMessage) => void;
  sendButton: HTMLButtonElement;
  setStatus: (text: string) => void;
}) => {
  const busy = (value: boolean) => {
    deps.sendButton.disabled = value;
    deps.fetchButton.disabled = value;
  };

  deps.sendButton.addEventListener('click', async () => {
    let local: LocalClipboard | undefined;
    try {
      local = await readLocal();
    } catch (error) {
      deps.setStatus(`Could not read this clipboard: ${(error as Error).message}`);
      return;
    }
    if (!local) {
      deps.setStatus('This clipboard holds no text or image.');
      return;
    }
    busy(true);
    deps.setStatus('Sending clipboard…');
    deps.send({ data: local.data, mime: local.mime, type: 'clipboard-send' });
  });

  deps.fetchButton.addEventListener('click', () => {
    busy(true);
    deps.setStatus('Fetching clipboard…');
    deps.send({ type: 'clipboard-fetch' });
  });

  /** The host's answer to either button. */
  return async (result: Extract<HostToViewerMessage, { type: 'clipboard' }>) => {
    busy(false);
    switch (result.action) {
      case 'sent': {
        deps.setStatus('Clipboard sent.');
        break;
      }
      case 'fetched': {
        if (!result.content) {
          deps.setStatus('The streamed clipboard is empty.');
          break;
        }
        try {
          await writeLocal(result.content);
          deps.setStatus(
            result.content.mime === 'image/png' ? 'Image copied here.' : 'Text copied here.',
          );
        } catch (error) {
          deps.setStatus(`Could not write this clipboard: ${(error as Error).message}`);
        }
        break;
      }
      case 'failed': {
        deps.setStatus(`Clipboard: ${result.message}`);
        break;
      }
    }
  };
};
