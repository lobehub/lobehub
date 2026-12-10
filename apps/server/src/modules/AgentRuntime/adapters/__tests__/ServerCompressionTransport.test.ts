// @vitest-environment node
import { DEFAULT_MINI_SYSTEM_AGENT_ITEM } from '@lobechat/const';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ServerCompressionTransport } from '../ServerCompressionTransport';

const getUserSettingsMock = vi.hoisted(() => vi.fn());
const appEnvMock = vi.hoisted(() => ({ SYSTEM_AGENT: '' as string | undefined }));

vi.mock('@/envs/app', () => ({ appEnv: appEnvMock }));

vi.mock('@/database/models/user', () => ({
  UserModel: class {
    getUserSettings = getUserSettingsMock;
  },
}));

describe('ServerCompressionTransport', () => {
  beforeEach(() => {
    getUserSettingsMock.mockReset();
    appEnvMock.SYSTEM_AGENT = '';
  });

  const createTransport = () => new ServerCompressionTransport({} as any, 'user-1');

  it('compresses a cold cache with the user’s Flash service model', async () => {
    getUserSettingsMock.mockResolvedValue({
      systemAgent: { tiers: { flash: { model: 'deepseek-chat', provider: 'deepseek' } } },
    });

    await expect(createTransport().resolveModel()).resolves.toEqual({
      model: 'deepseek-chat',
      provider: 'deepseek',
    });
  });

  it('compresses with the user’s context compression pick over their Flash tier', async () => {
    getUserSettingsMock.mockResolvedValue({
      systemAgent: {
        contextCompression: { model: 'gpt-5-mini', provider: 'openai' },
        tiers: { flash: { model: 'deepseek-chat', provider: 'deepseek' } },
      },
    });

    await expect(createTransport().resolveModel()).resolves.toEqual({
      model: 'gpt-5-mini',
      provider: 'openai',
    });
  });

  it('uses the deployment’s SYSTEM_AGENT context compression model when the user picked none', async () => {
    appEnvMock.SYSTEM_AGENT = 'contextCompression=google/gemini-flash-lite';
    getUserSettingsMock.mockResolvedValue({ systemAgent: {} });

    await expect(createTransport().resolveModel()).resolves.toEqual({
      model: 'gemini-flash-lite',
      provider: 'google',
    });
  });

  it('falls back to the deployment’s mini model when the user never picked a Flash model', async () => {
    getUserSettingsMock.mockResolvedValue({ systemAgent: {} });

    await expect(createTransport().resolveModel()).resolves.toEqual({
      model: DEFAULT_MINI_SYSTEM_AGENT_ITEM.model,
      provider: DEFAULT_MINI_SYSTEM_AGENT_ITEM.provider,
    });
  });

  it('tells the model to summarize instead of continuing, and which recent messages are kept', () => {
    const transport = createTransport();
    const kept = transport.buildPrefixInstruction({
      hasPreservedUserMessage: true,
      keptRecentMessageCount: 4,
      keptTailStart: {
        content:
          'Now   run the migration\nagainst staging and report back with the row counts per table',
        role: 'user',
      },
    });
    const toolOnlyStart = transport.buildPrefixInstruction({
      hasPreservedUserMessage: false,
      keptRecentMessageCount: 3,
      keptTailStart: { content: '', role: 'assistant', toolNames: ['readFile', 'grep'] },
    });
    const noAnchor = transport.buildPrefixInstruction({
      hasPreservedUserMessage: false,
      keptRecentMessageCount: 2,
    });
    const notKept = transport.buildPrefixInstruction({
      hasPreservedUserMessage: false,
      keptRecentMessageCount: 0,
    });

    expect(kept).toContain('Do NOT call any tools');
    expect(kept).toContain('### Key Facts & Decisions');
    expect(kept).toContain('Write the context snapshot of the conversation above');
    expect(kept).not.toContain('You write the context snapshot');
    expect(kept).toContain('repeated verbatim after your snapshot');
    expect(notKept).not.toContain('repeated verbatim after your snapshot');
    // The boundary is quoted, not only counted: persisted rows and wire messages
    // can differ when parallel tool results merge into one message.
    expect(kept).toContain(
      'Everything from the user message containing "Now run the migration against staging and report back with t…" onward (roughly the last 4 messages above) will also be kept verbatim',
    );
    expect(toolOnlyStart).toContain(
      'Everything from the assistant message calling `readFile`, `grep` onward (roughly the last 3 messages above)',
    );
    expect(noAnchor).toContain('The last 2 messages above will also be kept verbatim');
    expect(notKept).not.toContain('kept verbatim after your snapshot, so record that part');
    // The transcript-tag note applies only to the rewritten cold-path history.
    expect(kept).not.toContain('<tool_call>');
  });
});
