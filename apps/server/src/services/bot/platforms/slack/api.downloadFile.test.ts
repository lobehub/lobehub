// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MAX_IN_MEMORY_ATTACHMENT_BYTES } from '../loadAttachmentBuffer';
import { SlackApi, SlackFileTooLargeError } from './api';

describe('SlackApi.downloadFile size cap', () => {
  const fetchMock = vi.fn();
  let warn: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock);
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    fetchMock.mockReset();
    warn.mockRestore();
  });

  it('returns the bytes of a normal file', async () => {
    fetchMock.mockResolvedValue(
      new Response(Buffer.from('png-bytes'), { headers: { 'content-type': 'image/png' } }),
    );

    const buffer = await new SlackApi('xoxb-test').downloadFile('https://files.slack.com/a.png');

    expect(buffer.toString()).toBe('png-bytes');
    expect(fetchMock).toHaveBeenCalledWith('https://files.slack.com/a.png', {
      headers: { Authorization: 'Bearer xoxb-test' },
    });
    expect(warn).not.toHaveBeenCalled();
  });

  it('refuses a file whose content-length is over the cap, and logs it', async () => {
    const declared = MAX_IN_MEMORY_ATTACHMENT_BYTES + 1;
    const cancel = vi.fn();
    const body = new ReadableStream({ cancel, start: () => {} });
    fetchMock.mockResolvedValue(
      new Response(body, {
        headers: { 'content-length': String(declared), 'content-type': 'video/mp4' },
      }),
    );

    await expect(
      new SlackApi('xoxb-test').downloadFile('https://files.slack.com/big.mp4'),
    ).rejects.toThrow(/download limit/);
    expect(cancel).toHaveBeenCalled();

    const line = JSON.parse(warn.mock.calls[0][0] as string);
    expect(line).toMatchObject({
      bytes: declared,
      event: 'memory.large_allocation',
      limitBytes: MAX_IN_MEMORY_ATTACHMENT_BYTES,
      op: 'slack.downloadFile',
      rejected: true,
    });
  });

  it('stops a streamed body without content-length once it passes the cap', async () => {
    const chunk = new Uint8Array(MAX_IN_MEMORY_ATTACHMENT_BYTES / 2 + 1);
    let pulls = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls += 1;
        if (pulls > 3) controller.close();
        else controller.enqueue(chunk);
      },
    });
    fetchMock.mockResolvedValue(new Response(body));

    const error = await new SlackApi('xoxb-test')
      .downloadFile('https://files.slack.com/stream.bin')
      .catch((e) => e);
    expect(error).toBeInstanceOf(SlackFileTooLargeError);
    expect(pulls).toBeLessThanOrEqual(3);

    const line = JSON.parse(warn.mock.calls[0][0] as string);
    expect(line).toMatchObject({
      bytes: 2 * chunk.byteLength,
      limitBytes: MAX_IN_MEMORY_ATTACHMENT_BYTES,
      op: 'slack.downloadFile',
      rejected: true,
    });
  });
});
