import { beforeEach, describe, expect, it, vi } from 'vitest';

const create = vi.hoisted(() => vi.fn());

vi.mock('@anthropic-ai/sdk', () => ({
  default: class {
    messages = { create };
  },
}));

const { LobeGithubCopilotAI } = await import('./index');

const chat = async (payload: object, options?: object) => {
  const runtime = new LobeGithubCopilotAI({
    bearerToken: 'cached-bearer-token',
    bearerTokenExpiresAt: Date.now() + 600_000,
    oauthAccessToken: 'ghu_oauth',
  });
  await expect(
    runtime.chat(
      {
        messages: [
          { content: 'first', role: 'user' },
          {
            content: [
              { signature: 'openai-encrypted', thinking: 'gpt thought', type: 'thinking' },
              { text: 'gpt answer', type: 'text' },
            ],
            model: 'gpt-6.3-astra',
            role: 'assistant',
          },
          { content: 'second', role: 'user' },
          {
            content: [
              { signature: 'claude-signature', thinking: 'claude thought', type: 'thinking' },
              { text: 'claude answer', type: 'text' },
            ],
            model: 'claude-opus-5.6',
            role: 'assistant',
          },
          { content: 'third', role: 'user' },
        ],
        model: 'claude-opus-5.6',
        ...payload,
      } as any,
      options,
    ),
  ).rejects.toBeDefined();
  return create.mock.calls[0];
};

describe('GitHub Copilot Claude history', () => {
  beforeEach(() => {
    create.mockReset().mockRejectedValue({ status: 500 });
  });

  it('replays the thinking of Claude turns only', async () => {
    const [body] = await chat({});
    const sent = JSON.stringify(body.messages);

    expect(sent).toContain('claude-signature');
    expect(sent).toContain('gpt answer');
    expect(sent).not.toMatch(/openai-encrypted|gpt thought/);
  });

  it('asks Claude to drop mismatched thinking, with its beta', async () => {
    const [body, options] = await chat(
      { dropMismatchedThinking: true },
      { requestHeaders: { 'anthropic-beta': 'other-beta', 'x-trace': '1' } },
    );

    expect(body.thinking).toMatchObject({
      block_binding: { prefix_mismatch_behavior: 'drop_block' },
      type: 'adaptive',
    });
    expect(body).not.toHaveProperty('dropMismatchedThinking');
    expect(options.headers).toEqual({
      'anthropic-beta': 'other-beta,thinking-binding-controls-2026-08-01',
      'x-trace': '1',
    });
  });

  it('sends neither when the option is off', async () => {
    const [body, options] = await chat({});

    expect(JSON.stringify(body)).not.toContain('block_binding');
    expect(options.headers).toBeUndefined();
  });
});
