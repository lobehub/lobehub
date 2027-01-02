import type { MessageGlossaryRef, UIChatMessage } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import type { State } from '../../../store';
import { selectConversationGlossaryRefs } from './selectGlossaryRefs';

const sampleRefs: Record<string, MessageGlossaryRef> = {
  opensandbox: {
    entities: [
      {
        aiGenerated: false,
        aliases: ['OSB'],
        description: null,
        id: 'ent_os',
        name: 'OpenSandbox',
        shortDefinition: 'Cloud sandbox runtime.',
        type: 'product',
        url: null,
        visibility: 'private',
      },
    ],
    input: 'OpenSandbox',
    normalized: 'opensandbox',
    resolvedAt: '2027-01-02T11:18:41.035Z',
    status: 'resolved',
  },
};

const makeState = (partial: Partial<State>): State =>
  ({
    compressedHistoryPages: {},
    dbMessages: [],
    displayMessages: [],
    ...partial,
  }) as unknown as State;

describe('selectConversationGlossaryRefs', () => {
  it('reads persisted glossaryRefs synchronously from dbMessages on cold reload', () => {
    const state = makeState({
      dbMessages: [
        {
          content: 'Use [[OpenSandbox]]',
          id: 'msg_1',
          metadata: { glossaryRefs: sampleRefs },
          role: 'assistant',
        } as unknown as UIChatMessage,
      ],
    });

    expect(selectConversationGlossaryRefs('msg_1')(state)).toEqual(sampleRefs);
  });

  it('falls back to assistantGroup child block metadata when id is a nested block', () => {
    const state = makeState({
      displayMessages: [
        {
          children: [
            {
              content: 'Use [[OpenSandbox]]',
              id: 'block_2',
              metadata: { glossaryRefs: sampleRefs },
            },
          ],
          content: '',
          id: 'group_1',
          role: 'assistantGroup',
        } as unknown as UIChatMessage,
      ],
    });

    expect(selectConversationGlossaryRefs('block_2')(state)).toEqual(sampleRefs);
  });

  it('returns undefined when message carries no glossaryRefs', () => {
    const state = makeState({
      dbMessages: [
        {
          content: 'Plain text',
          id: 'msg_plain',
          role: 'assistant',
        } as unknown as UIChatMessage,
      ],
    });

    expect(selectConversationGlossaryRefs('msg_plain')(state)).toBeUndefined();
  });
});
