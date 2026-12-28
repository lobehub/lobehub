import { beforeEach, describe, expect, it, vi } from 'vitest';

import { aiAgentService } from './aiAgent';

const mocks = vi.hoisted(() => ({ config: vi.fn(), execAgent: vi.fn(), llmExecutor: vi.fn() }));
const { flags } = vi.hoisted(() => ({
  flags: { includeArtboardWorks: false, includeFileWorks: true },
}));

vi.mock('./workTypeOptIn', () => ({ workTypeOptIn: () => flags }));
vi.mock('@/helpers/gatewayMode', () => ({ getGatewayServerConfig: mocks.config }));

vi.mock('@/services/llmRelay', () => ({ buildLlmExecutorDeclaration: mocks.llmExecutor }));

vi.mock('@/libs/trpc/client', () => ({
  lambdaClient: { aiAgent: { execAgent: { mutate: mocks.execAgent } } },
}));

describe('aiAgentService.execAgentTask', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.config.mockReset();
    flags.includeArtboardWorks = false;
  });

  it('keeps the message command identity when delivery of the first attempt is unknown', async () => {
    mocks.config.mockReturnValue({ goAgentGatewayUrl: 'https://go.example' });
    mocks.execAgent
      .mockRejectedValueOnce(new Error('response lost'))
      .mockResolvedValueOnce({ success: true });
    const params = {
      agentId: 'agent-1',
      clientIds: { assistantMessageId: 'ast-1', topicId: 'topic-1', userMessageId: 'user-msg-1' },
      prompt: 'hi',
    };

    await expect(aiAgentService.execAgentTask(params)).rejects.toThrow('response lost');
    await aiAgentService.execAgentTask(params);

    expect(mocks.execAgent).toHaveBeenCalledTimes(2);
    for (const [input] of mocks.execAgent.mock.calls) {
      expect(input).toMatchObject({ clientCapabilities: ['go-v1'], commandId: 'user-msg-1' });
      expect(input).not.toHaveProperty('engine');
    }
  });

  it('sends the request of the previous engine where Go is not deployed', async () => {
    mocks.config.mockReturnValue({ agentGatewayUrl: 'https://gateway.example' });
    mocks.execAgent.mockResolvedValueOnce({ success: true });

    await aiAgentService.execAgentTask({
      agentId: 'agent-1',
      clientIds: { userMessageId: 'user-msg-1' } as never,
      prompt: 'hi',
    });

    const [request] = mocks.execAgent.mock.calls[0];
    expect(request).not.toHaveProperty('clientCapabilities');
    expect(request).not.toHaveProperty('commandId');
  });

  // The server renames a mirrored group member terminal to `member_runtime_end`
  // only for a client that declares it handles the new event.
  it('declares the stream features this client handles', async () => {
    mocks.execAgent.mockResolvedValueOnce({ success: true });
    const signal = new AbortController().signal;

    await aiAgentService.execAgentTask({ agentId: 'agt-1', prompt: 'hi' }, { signal });

    expect(mocks.execAgent).toHaveBeenCalledWith(
      {
        agentId: 'agt-1',
        prompt: 'hi',
        streamFeatures: ['file_works', 'image_tool_error_card', 'member_runtime_end'],
      },
      { signal },
    );
  });

  it('declares artboard Works separately when the feature is enabled', async () => {
    flags.includeArtboardWorks = true;
    mocks.execAgent.mockResolvedValueOnce({ success: true });
    await aiAgentService.execAgentTask({ agentId: 'agt-1', prompt: 'hi' });
    expect(mocks.execAgent.mock.calls[0][0].streamFeatures).toContain('artboard_works');
  });

  // Inside the `agent_llm_relay` rollout the tab offers to execute relayed LLM
  // calls; the server only relays to a run that carries this declaration.
  it('declares this tab as an LLM relay executor when the rollout includes it', async () => {
    const llmExecutor = { capabilities: ['llm_relay@1'], clientId: 'tab-1', providers: ['ollama'] };
    mocks.llmExecutor.mockReturnValueOnce(llmExecutor);
    mocks.execAgent.mockResolvedValueOnce({ success: true });

    await aiAgentService.execAgentTask({ agentId: 'agt-1', prompt: 'hi' });

    expect(mocks.execAgent).toHaveBeenCalledWith(
      expect.objectContaining({ llmExecutor }),
      undefined,
    );
  });
});
