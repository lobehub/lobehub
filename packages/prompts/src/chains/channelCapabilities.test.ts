import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { buildChannelToolGuide, CHANNEL_CAPABILITIES } from './channelCapabilities';
import {
  DECISION_ANSWER_RULE,
  DECISION_QUESTION_RULES,
  DECISION_REPORT_RULES,
} from './decisionQuestion';

const cliGuide = buildChannelToolGuide('cli');
const nativeGuide = buildChannelToolGuide('native');

/** Visible `lh channel ...` subcommands the CLI registers, read from its source. */
const registeredChannelCommands = () => {
  const source = readFileSync(
    resolve(__dirname, '../../../../apps/cli/src/commands/channel.ts'),
    'utf8',
  );
  const topLevel = [
    ...source.matchAll(/\bchannel\s*\.command\('([\w-]+)(?:[^']*)'(?!,\s*\{\s*hidden:\s*true)/g),
  ]
    .map((match) => match[1])
    .filter((name) => name !== 'thread');
  const threadSubcommands = [
    ...source.matchAll(/\bthread\s*\.command\('([\w-]+)(?:[^']*)'(?!,\s*\{\s*hidden:\s*true)/g),
  ].map((match) => `thread ${match[1]}`);
  return [...topLevel, ...threadSubcommands];
};

describe('channel capabilities', () => {
  it('lists every `lh channel` subcommand the CLI registers', () => {
    const covered = new Set(
      Object.values(CHANNEL_CAPABILITIES).flatMap((capability) => capability.cliCommands ?? []),
    );
    const registered = registeredChannelCommands();
    expect(registered.length).toBeGreaterThan(5);
    for (const name of registered) {
      expect(covered, `lh channel ${name}`).toContain(`channel ${name}`);
      expect(cliGuide).toContain(`lh channel ${name}`);
    }
  });

  it('names every builtin tool in the native guide and none of the CLI', () => {
    for (const capability of Object.values(CHANNEL_CAPABILITIES))
      for (const api of capability.native ?? []) expect(nativeGuide).toContain(api);
    expect(nativeGuide).not.toContain('lh ');
    expect(nativeGuide).toContain('**@mentions in your answer**');
    expect(nativeGuide).toContain('**readMessages with threadId**');
  });

  it('leaves tools out of the guide of a runtime that does not have them', () => {
    // Builtin only: the CLI has no askUser, stopThread, steerThread or watchThreads.
    for (const api of ['askUser', 'stopThread', 'steerThread', 'watchThreads', 'surfaceIds'])
      expect(cliGuide).not.toContain(api);
    // CLI only: a native run draws cards with its own tool.
    expect(nativeGuide).not.toContain('Answer with a card');
  });

  it('tells a native run that a picture goes in the text of a message, not in a parameter', () => {
    expect(nativeGuide).toContain('**Pictures and files in your messages**');
    expect(nativeGuide).toContain('Neither your answer nor postMessage takes attachments');
    expect(nativeGuide).toContain('`![short description](url)`');
    expect(nativeGuide).toContain('exportFile for a sandbox file');
    // A run that cannot post elsewhere is not told about the tool.
    const readOnly = buildChannelToolGuide('native', { allowedNativeApis: ['readMessages'] });
    expect(readOnly).toContain('**Pictures and files in your messages**');
    expect(readOnly).not.toContain('postMessage');
  });

  it('tells both runtimes how to ask for a decision', () => {
    for (const guide of [cliGuide, nativeGuide])
      for (const rule of [...DECISION_QUESTION_RULES, ...DECISION_REPORT_RULES])
        expect(guide).toContain(`\n  - ${rule}`);
    // A native run reads the item's shape from the tool itself.
    expect(cliGuide).toContain('surface: { operations }');
    expect(nativeGuide).not.toContain('surface: { operations }');
  });

  it('asks for answers that do something, and has a written answer followed', () => {
    for (const guide of [cliGuide, nativeGuide]) {
      expect(guide).toContain('Never add one that only means no or not yet');
      expect(guide).toContain('The one exception is when you advise against doing it');
      expect(guide).toContain(`\n  - ${DECISION_ANSWER_RULE}`);
    }
    expect(DECISION_ANSWER_RULE).toContain('It is the answer, not a side note');
  });

  it('writes a shared rule once, so both runtimes carry it', () => {
    for (const guide of [cliGuide, nativeGuide]) {
      expect(guide).toContain('awaitingApproval');
      expect(guide).toContain('<#chn_…>');
      expect(guide).toContain('one Agent per call');
    }
  });

  describe('restricted to some APIs', () => {
    const visitorApis = ['listChannels', 'postMessage', 'readMessage', 'readMessages'];
    const visitorGuide = buildChannelToolGuide('native', { allowedNativeApis: visitorApis });

    it('lists only what those APIs can do', () => {
      for (const api of visitorApis) expect(visitorGuide).toContain(`**${api}**`);
      expect(visitorGuide).toContain('**@mentions in your answer**');
      expect(visitorGuide).toContain('**postMessage with progress**');
    });

    it('never sends the model to an API it cannot call', () => {
      const blocked = Object.values(CHANNEL_CAPABILITIES)
        .flatMap((capability) => capability.native ?? [])
        .filter((api) => !visitorApis.includes(api));
      expect(blocked).toContain('sendMessage');
      for (const api of blocked) expect(visitorGuide).not.toMatch(new RegExp(`\\b${api}\\b`));
      // Thread capabilities read other Threads, which needs listThreads.
      expect(visitorGuide).not.toContain('Parallel work in Threads');
      expect(visitorGuide).not.toContain("ask Agents in your requester's other Channels");
    });

    it('says nothing about cards when the run cannot draw them', () => {
      expect(visitorGuide).toContain('lobe-a2ui renderUI');
      const noCards = buildChannelToolGuide('native', {
        allowedNativeApis: visitorApis,
        canDrawCards: false,
      });
      for (const word of ['renderUI', 'surfaceIds', 'card']) expect(noCards).not.toContain(word);
    });

    it('leaves the full guide unchanged', () => {
      expect(buildChannelToolGuide('native', { allowedNativeApis: undefined })).toBe(nativeGuide);
      expect(nativeGuide).toContain("ask Agents in your requester's other Channels");
      expect(nativeGuide).toContain(`not sendMessage and not a task`);
    });
  });

  it('paces progress updates by time and keeps them to findings, not steps', () => {
    for (const guide of [cliGuide, nativeGuide]) {
      expect(guide).toContain('at most one every three to five minutes of work');
      expect(guide).toContain('Never narrate what step you are on');
      expect(guide).not.toContain('the current step');
    }
  });

  it('names other capabilities the way each runtime calls them', () => {
    expect(nativeGuide).toContain('find them with listChannels by their name');
    expect(cliGuide).toContain('find them with `lh channel list` by their name');
  });

  it('teaches the CLI guide how to attach A2UI cards to channel posts', () => {
    expect(cliGuide).toContain('--card <card.json>');
    expect(cliGuide).toContain('--surface-id <id>');
    expect(cliGuide).toContain('--no-cards');
  });

  it('teaches the CLI guide how to request and type one-time device passwords without leaking into the native guide', () => {
    expect(cliGuide).toContain('lh device secret ask');
    expect(cliGuide).toContain('lh device secret type <handle>');
    expect(cliGuide).toContain('lh term new --name <name> -- <command>');
    expect(nativeGuide).not.toContain('Need a one-time device password');
  });

  it('keeps public Agent hand-offs in plain language with linked technical specs for both runtimes', () => {
    for (const guide of [cliGuide, nativeGuide]) {
      expect(guide).toContain('a brief, plain-language request');
      expect(guide).toContain('Keep a public Channel post in plain language too');
    }
  });
});
