// @vitest-environment node
import { ModelProvider } from 'model-bank';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { LobeSinoGateAI, params } from './index';

describe('LobeSinoGateAI', () => {
  let instance: InstanceType<typeof LobeSinoGateAI>;

  beforeEach(() => {
    instance = new LobeSinoGateAI({ apiKey: 'sk-sg-test' });
    vi.spyOn(instance['client'].chat.completions, 'create').mockResolvedValue(
      new ReadableStream() as any,
    );
  });

  it('should export params with default SinoGate baseURL and provider', () => {
    expect(params.baseURL).toBe('https://api.sinogate.ai/v1');
    expect(params.provider).toBe(ModelProvider.SinoGate);
  });

  it('should disable debug by default and enable when DEBUG_SINOGATE_CHAT_COMPLETION=1', () => {
    delete process.env.DEBUG_SINOGATE_CHAT_COMPLETION;
    expect(params.debug.chatCompletion()).toBe(false);

    process.env.DEBUG_SINOGATE_CHAT_COMPLETION = '1';
    expect(params.debug.chatCompletion()).toBe(true);
    delete process.env.DEBUG_SINOGATE_CHAT_COMPLETION;
  });

  it('should call chat completions with the requested model', async () => {
    await instance.chat({
      messages: [{ content: 'Hello', role: 'user' }],
      model: 'deepseek-v4-1-flash-261017',
      stream: true,
    });

    expect(instance['client'].chat.completions.create).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'deepseek-v4-1-flash-261017',
      }),
      expect.anything(),
    );
  });
});
