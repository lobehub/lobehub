// @vitest-environment node
import { DEFAULT_MINI_SYSTEM_AGENT_ITEM } from '@lobechat/const';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ServerCompressionTransport } from '../ServerCompressionTransport';

const getUserSettingsMock = vi.hoisted(() => vi.fn());

vi.mock('@/database/models/user', () => ({
  UserModel: class {
    getUserSettings = getUserSettingsMock;
  },
}));

describe('ServerCompressionTransport', () => {
  beforeEach(() => {
    getUserSettingsMock.mockReset();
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
    });
    const notKept = transport.buildPrefixInstruction({
      hasPreservedUserMessage: false,
      keptRecentMessageCount: 0,
    });

    expect(kept).toContain('Do NOT call any tools');
    expect(kept).toContain('### Key Information');
    expect(kept).toContain('repeated verbatim after your summary');
    expect(notKept).not.toContain('repeated verbatim after your summary');
    expect(kept).toContain('The last 4 messages above will also be kept verbatim');
    expect(notKept).not.toContain('kept verbatim after your summary, so summarize them');
    // The transcript-tag note applies only to the rewritten cold-path history.
    expect(kept).not.toContain('<tool_call>');
  });
});
