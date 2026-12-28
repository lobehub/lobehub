import { ChannelApiName, ChannelIdentifier } from '@lobechat/const';
import type { UIChatMessage } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import { channelProgressReminder } from './channelProgressReminder';

const at = (minute: number) => new Date(Date.UTC(2026, 11, 27, 10, minute));
const manifest = {
  api: [
    {
      description: '',
      name: ChannelApiName.postMessage,
      parameters: { properties: { progress: { type: 'string' } }, type: 'object' as const },
    },
  ],
};
const post = (args: object) => ({
  apiName: ChannelApiName.postMessage,
  arguments: JSON.stringify(args),
  identifier: ChannelIdentifier,
});
const flat = (args: object, minute: number) =>
  ({ createdAt: at(minute), plugin: post(args), role: 'tool' }) as unknown as UIChatMessage;
const folded = (args: object, minute: number) =>
  ({
    children: [{ tools: [{ ...post(args), result: { createdAt: at(minute) } }] }],
    role: 'assistantGroup',
  }) as unknown as UIChatMessage;

const remind = (minute: number, messages: UIChatMessage[] = [], tool: any = manifest) => {
  const content = channelProgressReminder({
    manifest: tool,
    messages,
    now: at(minute).getTime(),
    startedAt: at(0).toISOString(),
  })?.content;
  return content?.type === 'text' ? content.text : undefined;
};

describe('channelProgressReminder', () => {
  it('waits five minutes, then names the call to make', () => {
    expect(remind(4)).toBeUndefined();
    expect(remind(5)).toContain('over 5 minutes');
    expect(remind(5)).toContain('postMessage with progress "update"');
  });

  it('keeps the same text between intervals, so it stays in the prompt cache', () => {
    expect(remind(9)).toBe(remind(5));
    expect(remind(10)).toContain('over 10 minutes');
  });

  it.each([
    ['flat', flat],
    ['folded into its assistant', folded],
  ])('starts over from the last update, %s', (_shape, row) => {
    expect(remind(9, [row({ content: 'found it', progress: 'update' }, 6)])).toBeUndefined();
    expect(remind(11, [row({ content: 'found it', progress: 'update' }, 6)])).toContain(
      'over 5 minutes',
    );
  });

  it('does not take a post elsewhere for an update', () => {
    expect(remind(6, [flat({ channelId: 'chn_2', content: 'done' }, 5)])).toBeDefined();
  });

  it('stays quiet when the run cannot post updates', () => {
    expect(remind(6, [], { api: [] })).toBeUndefined();
    expect(
      remind(6, [], { api: [{ name: ChannelApiName.postMessage, parameters: {} }] }),
    ).toBeUndefined();
  });
});
