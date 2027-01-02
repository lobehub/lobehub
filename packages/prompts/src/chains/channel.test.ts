import { describe, expect, it } from 'vitest';

import {
  CHANNEL_CLI_INSTRUCTIONS,
  CHANNEL_CLI_TOOL_APIS,
  CHANNEL_INSTRUCTIONS,
  CHANNEL_REPLY_GUIDELINES,
  projectChannelHistory,
} from './channel';

describe('channel reply guidelines', () => {
  it('includes the public-reply policy with the technical-detail exception', () => {
    expect(CHANNEL_INSTRUCTIONS).toContain(CHANNEL_REPLY_GUIDELINES);
    expect(CHANNEL_REPLY_GUIDELINES).toContain('display names');
    expect(CHANNEL_REPLY_GUIDELINES).toContain('never by internal sequence numbers as citations');
    expect(CHANNEL_REPLY_GUIDELINES).toContain('user explicitly asks');
    expect(CHANNEL_REPLY_GUIDELINES).toContain('earlier participants');
    expect(CHANNEL_REPLY_GUIDELINES).toContain(
      'not a dossier of past messages, directories or tasks',
    );
  });

  it('asks for conclusion-first, flat messages and single-choice decisions', () => {
    expect(CHANNEL_REPLY_GUIDELINES).toContain('lead with the conclusion');
    expect(CHANNEL_REPLY_GUIDELINES).toContain('one conclusion per message');
    expect(CHANNEL_REPLY_GUIDELINES).toContain('no headings, tables or nested lists');
    expect(CHANNEL_REPLY_GUIDELINES).toContain('in asides or parentheses');
    expect(CHANNEL_REPLY_GUIDELINES).toContain('one concrete choice with your recommendation');
    expect(CHANNEL_CLI_INSTRUCTIONS).toContain(CHANNEL_REPLY_GUIDELINES);
  });

  it('keeps routine runs with nothing to report silent', () => {
    expect(CHANNEL_CLI_INSTRUCTIONS).toContain('A scheduled or routine run that finds nothing new');
  });

  it('asks for plain human language and linked specs instead of raw code dumps, including on Agent hand-offs', () => {
    expect(CHANNEL_REPLY_GUIDELINES).toContain('Write in plain human language');
    expect(CHANNEL_REPLY_GUIDELINES).toContain('put those details in a document, issue or PR');
    expect(CHANNEL_REPLY_GUIDELINES).toContain('handing work to another Agent in a public Channel');
    for (const instructions of [CHANNEL_INSTRUCTIONS, CHANNEL_CLI_INSTRUCTIONS]) {
      expect(instructions).toContain('Write in plain human language');
      expect(instructions).toContain('link the spec instead of pasting it inline');
    }
  });
});

describe('channel instructions per runtime', () => {
  it('gives an external runtime every lh channel command, including posting in another Channel', () => {
    for (const command of [
      'lh channel history',
      'lh channel message',
      'lh channel react',
      'lh channel list',
      'lh channel send',
      'lh channel post',
      '--channel <channelId>',
      '--user <userId>',
      'lh channel thread create',
      'lh channel thread list',
      'lh channel thread gather',
      'lh channel thread rename',
      'lh channel thread archive',
      'lh card render',
      'lh file upload',
      'lh connector request',
      'lh vault request',
    ])
      expect(CHANNEL_CLI_INSTRUCTIONS).toContain(command);
    expect(CHANNEL_CLI_INSTRUCTIONS).toContain('LOBEHUB_CLI');
    expect(CHANNEL_CLI_INSTRUCTIONS).not.toContain('postMessage');
  });

  it('tells an external runtime that its LobeHub tools do the same, and when to move an exchange', () => {
    expect(CHANNEL_CLI_INSTRUCTIONS).toContain('`lobehub_search` with category `lobe-channel`');
    expect(CHANNEL_CLI_INSTRUCTIONS).toMatch(
      /lh channel thread gather.*when it has turned into longer work.*or because the person asks/,
    );
    expect(CHANNEL_INSTRUCTIONS).not.toContain('lobehub_search');
  });

  it('has every runtime send a picture whose url a tool gave, instead of saying it cannot', () => {
    for (const instructions of [CHANNEL_INSTRUCTIONS, CHANNEL_CLI_INSTRUCTIONS]) {
      expect(instructions).toContain('Your messages have no separate attachments');
      expect(instructions).toContain('do not look for a way to export or upload it again');
      expect(instructions).toContain('Never answer that you cannot attach a picture');
    }
  });

  it('asks every runtime for a line every so often on longer work, not before each call', () => {
    for (const instructions of [CHANNEL_INSTRUCTIONS, CHANNEL_CLI_INSTRUCTIONS]) {
      expect(instructions).toContain('Your first turn has nothing to report yet');
      expect(instructions).toContain(
        'Each time you finish a part of the work, or about once a minute',
      );
      expect(instructions).toContain('This line is not a message');
    }
  });

  it('offers it only the tools its guide explains', () => {
    for (const api of ['readMessages', 'createThread', 'gatherThread', 'postMessage'])
      expect(CHANNEL_CLI_TOOL_APIS).toContain(api);
    for (const api of ['askUser', 'steerThread', 'stopThread', 'watchThreads'])
      expect(CHANNEL_CLI_TOOL_APIS).not.toContain(api);
  });

  it('lets an external runtime post progress where it is answering on long work', () => {
    expect(CHANNEL_CLI_INSTRUCTIONS).toContain('lh channel post --progress');
    expect(CHANNEL_CLI_INSTRUCTIONS).toContain('--needs-action');
    expect(CHANNEL_CLI_INSTRUCTIONS).toContain('when it expires');
    expect(CHANNEL_CLI_INSTRUCTIONS).toContain(
      'a progress update there goes through `lh channel post --progress',
    );
    expect(CHANNEL_CLI_INSTRUCTIONS).not.toContain('Only your final answer is published');
  });

  it('leaves the CLI and builtin tool lists out of a native run, whose tools describe themselves', () => {
    expect(CHANNEL_INSTRUCTIONS).not.toContain('lh channel');
    expect(CHANNEL_INSTRUCTIONS).not.toContain('lobe-channel.');
    expect(CHANNEL_INSTRUCTIONS).toContain('postMessage with that userId');
  });

  it('shares the request context, reply guidelines and reference rule between both', () => {
    for (const instructions of [CHANNEL_INSTRUCTIONS, CHANNEL_CLI_INSTRUCTIONS]) {
      expect(instructions).toContain('channel_request');
      expect(instructions).toContain(CHANNEL_REPLY_GUIDELINES);
      expect(instructions).toContain('<#chn_…>');
    }
  });
});

describe('projectChannelHistory', () => {
  const message = {
    author: { id: 'agent', name: 'Codex', type: 'agent' },
    content: 'Check the deploy logs',
    contentLength: 21,
    id: 'message',
    sequence: 1,
    threadId: null,
    truncated: false,
  } as const;
  const project = (extra: object) =>
    projectChannelHistory({
      cutoffSequence: 1,
      messages: [{ ...message, ...extra }],
      nextBeforeSequence: null,
    }).messages?.[0];

  it('names the Agent that posted for a person', () => {
    expect(project({ via: { agentId: 'agent-relayer', name: 'Project Agent' } })).toMatchObject({
      via: 'Project Agent',
    });
  });

  it('says when a message was sent, so an old one does not read as just now', () => {
    expect(project({ createdAt: '2026-12-22T16:44:15.123Z' })).toMatchObject({
      createdAt: '2026-12-22T16:44:15.123Z',
    });
    for (const instructions of [CHANNEL_INSTRUCTIONS, CHANNEL_CLI_INSTRUCTIONS])
      expect(instructions).toContain('`at` is when a message was sent, in UTC');
  });

  it('gives a voice message its length', () => {
    expect(project({ voice: { durationMs: 12_400 } })).toMatchObject({ voice: '12s' });
  });

  it('names the conversation with another Agent behind a report', () => {
    const receipt = {
      agent: { agentId: 'agent-other', name: 'Reviewer' },
      channelId: 'chn_pair',
      channelTitle: 'Codex · Reviewer',
      messageId: 'answer',
    };
    expect(project({ receipt })).toMatchObject({
      exchange: 'chn_pair',
      replyFrom: '#Codex · Reviewer',
    });
  });
});
