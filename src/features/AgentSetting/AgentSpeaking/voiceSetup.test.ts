import { beforeEach, describe, expect, it, vi } from 'vitest';

import { aiChatService } from '@/services/aiChat';

import {
  composeVoicePatch,
  composeVoiceRestore,
  toVoiceSetup,
  type VoiceFields,
  writeVoiceSetup,
} from './voiceSetup';

vi.mock('@/services/aiChat', () => ({ aiChatService: { generateJSON: vi.fn() } }));

const setup = {
  openingMessage: '我是苏芒\n论文丢过来',
  openingQuestions: ['看看 [[论文链接]]'],
  workingStatus: '翻仓库找反例',
};
const empty: VoiceFields = {
  openingMessage: '',
  openingQuestions: [],
  speakingStyle: '',
  workingStatusText: '',
};

describe('toVoiceSetup', () => {
  it('drops blanks, repeats and full stops, and a status too long for its line', () => {
    expect(
      toVoiceSetup({
        openingMessage: ' 我是老周。 ',
        openingQuestions: ['审一下 [[合同]]。', '', '审一下 [[合同]]', 'a', 'b', 'c', 'd'],
        workingStatus: 'digging through the diff',
      }),
    ).toEqual({
      openingMessage: '我是老周。',
      openingQuestions: ['审一下 [[合同]]', 'a', 'b', 'c'],
      workingStatus: '',
    });
  });

  it('treats an answer without an opening as a failure', () => {
    expect(() => toVoiceSetup({ ...setup, openingMessage: ' ' })).toThrow();
    expect(() => toVoiceSetup(null)).toThrow();
  });
});

describe('writeVoiceSetup', () => {
  beforeEach(() => vi.mocked(aiChatService.generateJSON).mockReset());

  it('is traced as its own scenario', async () => {
    vi.mocked(aiChatService.generateJSON).mockResolvedValue({ data: setup } as never);

    await writeVoiceSetup(
      { agentId: 'agent-1', lines: ['行吧'], locale: 'zh-CN', typing: '短句' },
      new AbortController(),
    );

    expect(vi.mocked(aiChatService.generateJSON).mock.calls[0][0].tracing).toMatchObject({
      agentId: 'agent-1',
      scenario: 'agent_voice_setup',
      schemaName: 'AgentVoiceSetup',
    });
  });
});

describe('what a setup saves', () => {
  it('fills everything of an agent that has nothing yet', () => {
    expect(composeVoicePatch({ before: empty, now: empty, setup, withOpening: true })).toEqual({
      chatConfig: { workingStatusText: '翻仓库找反例' },
      openingMessage: '我是苏芒\n论文丢过来',
      openingQuestions: ['看看 [[论文链接]]'],
    });
  });

  it('puts an existing message in the new voice and keeps the questions', () => {
    const before = { ...empty, openingMessage: '我是苏芒。', openingQuestions: ['我写的'] };
    const patch = composeVoicePatch({ before, now: before, setup, withOpening: true });

    expect(patch.openingMessage).toBe('我是苏芒\n论文丢过来');
    expect(patch).not.toHaveProperty('openingQuestions');
  });

  it('leaves alone what the user typed in the meantime', () => {
    const now = {
      ...empty,
      openingMessage: '我刚写的',
      openingQuestions: ['我刚加的'],
      workingStatusText: '写稿中',
    };

    expect(composeVoicePatch({ before: empty, now, setup, withOpening: true })).toEqual({});
  });

  it('sets no opening for an agent that has none', () => {
    expect(composeVoicePatch({ before: empty, now: empty, setup, withOpening: false })).toEqual({
      chatConfig: { workingStatusText: '翻仓库找反例' },
    });
    expect(composeVoiceRestore(empty, false)).toEqual({
      chatConfig: { speakingStyle: '', workingStatusText: '' },
    });
  });
});
