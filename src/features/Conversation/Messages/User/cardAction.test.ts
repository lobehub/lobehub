import { actionToMessage } from '@lobehub/a2ui/action';
import { describe, expect, it } from 'vitest';

import {
  cardActionCopyText,
  findCardSurface,
  findSurfaceActionMessage,
  readCardAction,
} from './cardAction';

const surface = {
  operations: [
    {
      updateComponents: {
        components: [
          { id: 'role', label: 'Role', value: { path: '/role' } },
          {
            id: 'tone',
            label: 'Tone',
            options: [
              { label: 'Casual', value: 'casual' },
              { label: 'Formal', value: 'formal' },
            ],
            value: { path: '/tone' },
          },
        ],
        surfaceId: 'innei-profile',
      },
    },
  ],
  surfaceId: 'innei-profile',
  title: 'Innei',
} as any;

const followUp = actionToMessage(
  {
    context: { message: '用这张画像帮我写一段简短的个人自我介绍' },
    name: 'followUp',
    surfaceId: 'innei-profile',
    userMessage: '用这张画像帮我写一段简短的个人自我介绍',
  } as any,
  surface,
);

const submit = actionToMessage(
  {
    context: { role: 'Engineer', tone: 'formal' },
    name: 'submit',
    surfaceId: 'innei-profile',
  } as any,
  surface,
);

describe('readCardAction', () => {
  it('is undefined for a message the person typed', () => {
    expect(readCardAction('hello <b>there</b>')).toBeUndefined();
  });

  it('reads the line the card wrote and its title, without repeating that line as a field', () => {
    expect(readCardAction(followUp)).toEqual({
      fields: [],
      surfaceId: 'innei-profile',
      text: '用这张画像帮我写一段简短的个人自我介绍',
      title: 'Innei',
    });
  });

  it("lists submitted values under the card's labels when the card is loaded", () => {
    expect(readCardAction(submit, surface)?.fields).toEqual([
      { key: 'role', label: 'Role', value: 'Engineer' },
      { key: 'tone', label: 'Tone', value: 'Formal' },
    ]);
    expect(readCardAction(submit)?.text).toBe('submit');
  });
});

describe('cardActionCopyText', () => {
  it('copies the readable line and values, not the action block', () => {
    expect(cardActionCopyText(followUp)).toBe('用这张画像帮我写一段简短的个人自我介绍');
    expect(cardActionCopyText(submit)).toBe('submit\nrole: Engineer\ntone: formal');
    expect(cardActionCopyText('plain')).toBe('plain');
  });
});

describe('findCardSurface', () => {
  const toolMessage = (surfaceId: string, extra: Record<string, unknown> = {}) =>
    ({
      plugin: { apiName: 'renderUI', identifier: 'lobe-a2ui' },
      pluginState: { surface: { operations: [], surfaceId, ...extra } },
      role: 'tool',
    }) as any;

  it('finds the latest drawing of the surface among the conversation messages', () => {
    const first = toolMessage('innei-profile', { title: 'v1' });
    const latest = toolMessage('innei-profile', { title: 'v2' });

    expect(
      findCardSurface(
        [first, toolMessage('other'), latest, { role: 'user' } as any],
        'innei-profile',
      ),
    ).toBe(latest.pluginState.surface);
    expect(findCardSurface([first], 'missing')).toBeUndefined();
  });
});

describe('inline cards', () => {
  const form = JSON.stringify({
    components: [
      { children: ['name', 'send'], component: 'Column', id: 'root' },
      { component: 'TextField', id: 'name', label: 'Name', value: { '@path': '/name' } },
      {
        action: { event: { context: { name: { '@path': '/name' } }, name: 'submit' } },
        child: 'send_label',
        component: 'Button',
        id: 'send',
      },
      { component: 'Text', id: 'send_label', text: 'Send' },
    ],
    data: { name: '' },
  });
  const assistant = {
    content: ['Fill this in:', '```a2ui card', form, '```'].join('\n'),
    id: 'msg_reply_1',
    role: 'assistant',
  } as any;
  const surfaceId = 'inline_msg_reply_1_0';
  const sent = actionToMessage(
    { context: { name: 'Ada' }, name: 'submit', surfaceId } as any,
    { surfaceId } as any,
  );

  it('finds the card a fence drew, so submitted values read under its labels', () => {
    const record = findCardSurface([assistant], surfaceId);

    expect(record?.surfaceId).toBe(surfaceId);
    expect(readCardAction(sent, record)?.fields).toEqual([
      { key: 'name', label: 'Name', value: 'Ada' },
    ]);
  });

  it('reads the title of a card that has a heading', async () => {
    const { validateSurface } = await import('@lobehub/a2ui/validate');
    const titled = JSON.stringify({
      components: [
        { children: ['head', 'name'], component: 'Column', id: 'root' },
        { component: 'Heading', id: 'head', text: 'Trip preferences' },
        { component: 'TextField', id: 'name', label: 'Name', value: { '@path': '/name' } },
      ],
      data: { name: '' },
    });
    const reply = {
      content: ['```a2ui card', titled, '```'].join('\n'),
      id: 'msg_titled',
      role: 'assistant',
    } as any;
    const id = 'inline_msg_titled_0';
    const drawn = validateSurface(
      (
        await import('@/features/Conversation/Markdown/plugins/LobeA2ui/inlineSurface')
      ).parseInlineSurface(titled, {
        lenient: true,
        surfaceId: id,
      })!,
    );
    if (!drawn.ok) throw new Error(drawn.errors.join('; '));
    const message = actionToMessage(
      { context: { name: 'Ada' }, name: 'submit', surfaceId: id } as any,
      drawn.record,
    );

    expect(readCardAction(message, findCardSurface([reply], id))?.title).toBe('Trip preferences');
  });

  it('returns the same record while the message is unchanged', () => {
    expect(findCardSurface([assistant], surfaceId)).toBe(findCardSurface([assistant], surfaceId));
  });

  it.each([
    ['a fence the message does not have', 'inline_msg_reply_1_1'],
    ['a message not in the conversation', 'inline_msg_other_0'],
  ])('is undefined for %s', (_, id) => {
    expect(findCardSurface([assistant], id)).toBeUndefined();
  });

  it('finds the message that submitted a card, and only for that card', () => {
    const messages = [assistant, { content: sent, id: 'msg_user_2', role: 'user' }] as any;

    expect(findSurfaceActionMessage(messages, surfaceId)).toBe(sent);
    expect(findSurfaceActionMessage(messages, 'inline_msg_reply_1_1')).toBeUndefined();
    expect(findSurfaceActionMessage([assistant], surfaceId)).toBeUndefined();
  });
});
