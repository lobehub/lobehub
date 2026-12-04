import { actionToMessage } from '@lobehub/a2ui/action';
import { describe, expect, it } from 'vitest';

import { cardActionCopyText, findCardSurface, readCardAction } from './cardAction';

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
