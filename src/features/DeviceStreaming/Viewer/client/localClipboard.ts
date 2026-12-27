import type { ClipboardMime } from '@lobechat/electron-client-ipc/streaming';

export interface ClipboardContent {
  data: ArrayBuffer;
  mime: ClipboardMime;
}

/** This device's clipboard: an image first, as the publisher reads its own clipboard; else text. */
export const readLocalClipboard = async (): Promise<ClipboardContent | undefined> => {
  const items = await navigator.clipboard.read();
  for (const mime of ['image/png', 'text/plain'] as const) {
    const item = items.find((candidate) => candidate.types.includes(mime));
    if (item) return { data: await (await item.getType(mime)).arrayBuffer(), mime };
  }
  return undefined;
};

export const writeLocalClipboard = async ({ data, mime }: ClipboardContent) => {
  if (mime === 'text/plain') {
    await navigator.clipboard.writeText(new TextDecoder().decode(data));
    return;
  }
  await navigator.clipboard.write([
    new ClipboardItem({ [mime]: new Blob([data], { type: mime }) }),
  ]);
};
