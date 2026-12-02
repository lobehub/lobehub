// @vitest-environment node
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import { channelMessages, files } from '../../../schemas';
import type { LobeChatDatabase } from '../../../type';
import { ChannelExecutionRepository } from '..';
import { hasSentRequest } from '../send';
import { createChannelFixture, jobsOf, lease } from './testUtils';

const db: LobeChatDatabase = await getTestDB();
const fixture = createChannelFixture(db, 'channel-voice');
const execution = new ChannelExecutionRepository(db);

beforeEach(fixture.setup);
afterEach(fixture.cleanup);

const createFile = async (name: string, fileType = 'audio/mp4') => {
  const [file] = await db
    .insert(files)
    .values({
      fileType,
      name,
      size: 1,
      url: `files/${name}`,
      userId: fixture.memberId,
      workspaceId: fixture.workspaceId,
    })
    .returning();
  return file.id;
};

const voice = { durationMs: 12_400, waveform: [0, 0.25, 1] };

describe('a voice message', () => {
  it('stores its kind and recording, and reads back with them everywhere a client looks', async () => {
    const { asMember, channel } = await fixture.createTeamChannel();
    // iOS stores its recording as `audio/x-m4a`.
    const audio = await createFile('voice.m4a', 'audio/x-m4a');

    const sent = await asMember.send(channel.id, {
      content: 'Ship it today',
      fileIds: [audio],
      requestKey: 'voice-1',
      routing: 'fallback',
      voice,
    });

    expect(sent).toMatchObject({
      content: 'Ship it today',
      kind: 'voice',
      metadata: { voice },
    });
    const [seen] = (await asMember.detail(channel.id)).messages;
    expect(seen).toMatchObject({ fileIds: [audio], kind: 'voice', voice });
    expect(
      (await asMember.list()).find((item) => item.id === channel.id)?.lastMessage,
    ).toMatchObject({
      attachments: { count: 1, fileType: 'audio/x-m4a' },
      content: 'Ship it today',
      kind: 'voice',
      voice: { durationMs: 12_400 },
    });
  });

  it('marks a text message as such in the list and detail', async () => {
    const { asMember, channel } = await fixture.createTeamChannel();
    await asMember.send(channel.id, { content: 'Hi', requestKey: 'text', routing: 'fallback' });

    const [seen] = (await asMember.detail(channel.id)).messages;
    expect(seen).toMatchObject({ kind: 'text', voice: null });
    expect(
      (await asMember.list()).find((item) => item.id === channel.id)?.lastMessage,
    ).toMatchObject({ kind: 'text', voice: null });
  });

  it('may have an empty transcript, when nothing intelligible was said', async () => {
    const { asMember, channel } = await fixture.createTeamChannel();
    const sent = await asMember.send(channel.id, {
      content: '',
      fileIds: [await createFile('silence.m4a')],
      requestKey: 'silence',
      routing: 'fallback',
      voice,
    });

    expect(sent).toMatchObject({ content: '', kind: 'voice' });
  });

  it('hands the run its length with the transcript and the recording', async () => {
    const { asMember, channel } = await fixture.createTeamChannel();
    const agent = await fixture.addAgent(channel.id, 'Coder');
    const audio = await createFile('voice.m4a');
    const message = await asMember.send(channel.id, {
      content: 'Check the logs',
      fileIds: [audio],
      mentions: [agent.id],
      requestKey: 'voice-run',
      routing: 'decision',
      voice,
    });
    const [job] = await jobsOf(db, message.id);
    await execution.claim(channel.id, job.id, lease);

    expect(await execution.input(channel.id, job.id)).toEqual([
      expect.objectContaining({
        content: 'Check the logs',
        fileIds: [audio],
        id: message.id,
        voice: { durationMs: 12_400 },
      }),
    ]);
  });

  it('matches a retry by its recording, not a transcript worded differently', async () => {
    const { asMember, channel } = await fixture.createTeamChannel();
    const audio = await createFile('voice.m4a');
    const input = {
      content: 'Ship it today',
      fileIds: [audio],
      requestKey: 'retry',
      routing: 'fallback' as const,
      voice,
    };
    const sent = await asMember.send(channel.id, input);

    expect(
      await hasSentRequest(db, {
        channelId: channel.id,
        requestKey: 'retry',
        userId: fixture.memberId,
      }),
    ).toBe(true);
    expect(
      await hasSentRequest(db, {
        channelId: channel.id,
        requestKey: 'retry',
        userId: fixture.ownerId,
      }),
    ).toBe(false);
    const { channel: other } = await fixture.createTeamChannel('Other');
    expect(
      await hasSentRequest(db, {
        channelId: other.id,
        requestKey: 'retry',
        userId: fixture.memberId,
      }),
    ).toBe(false);
    await expect(
      asMember.send(channel.id, { ...input, content: 'Ship it to day' }),
    ).resolves.toMatchObject({ content: 'Ship it today', id: sent.id });
    await expect(
      asMember.send(channel.id, { ...input, fileIds: [await createFile('other.m4a')] }),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
    // A text message sent under the same key is a different message, even with the same file.
    await expect(
      asMember.send(channel.id, {
        content: 'Ship it today',
        fileIds: [audio],
        requestKey: 'retry',
        routing: 'fallback',
      }),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(
      asMember.send(channel.id, {
        content: 'Ship it today',
        requestKey: 'retry',
        routing: 'fallback',
      }),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('refuses anything but exactly one audio file, a card, or a recording out of bounds', async () => {
    const { asMember, channel } = await fixture.createTeamChannel();
    const [audio, other] = [await createFile('a.m4a'), await createFile('b.m4a')];
    const text = await createFile('notes.txt', 'text/plain');
    const base = { content: '', requestKey: 'bad', routing: 'fallback' as const, voice };

    await expect(asMember.send(channel.id, base)).rejects.toThrow(
      'A voice message attaches exactly its one recording',
    );
    await expect(
      asMember.send(channel.id, { ...base, fileIds: [audio, other] }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    await expect(asMember.send(channel.id, { ...base, fileIds: [text] })).rejects.toThrow(
      'A voice message attaches an audio file',
    );
    await expect(
      asMember.send(channel.id, {
        ...base,
        card: { type: 'user', userId: fixture.ownerId },
        fileIds: [audio],
      }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    for (const bad of [
      { durationMs: 0, waveform: [] },
      { durationMs: 300_001, waveform: [] },
      { durationMs: 1.5, waveform: [] },
      { durationMs: 1000, waveform: [1.2] },
      { durationMs: 1000, waveform: Array.from({ length: 65 }, () => 0.5) },
    ])
      await expect(
        asMember.send(channel.id, { ...base, fileIds: [audio], voice: bad }),
      ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(
      await db.select().from(channelMessages).where(eq(channelMessages.channelId, channel.id)),
    ).toHaveLength(0);
  });

  it('drops the recording with the message', async () => {
    const { asMember, channel } = await fixture.createTeamChannel();
    const sent = await asMember.send(channel.id, {
      content: 'Oops',
      fileIds: [await createFile('voice.m4a')],
      requestKey: 'gone',
      routing: 'fallback',
      voice,
    });
    await asMember.deleteMessage(channel.id, sent.id);

    const [seen] = (await asMember.detail(channel.id)).messages;
    expect(seen.voice).toBeNull();
    const [row] = await db.select().from(channelMessages).where(eq(channelMessages.id, sent.id));
    expect(row.metadata).not.toHaveProperty('voice');
  });
});
