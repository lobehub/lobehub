import { describe, expect, it } from 'vitest';

import type { PipelineContext } from '../../types';
import { SourceDeviceInjector } from '../SourceDeviceInjector';

const createContext = (messages: any[]): PipelineContext => ({
  initialState: { messages: [], model: 'test-model', provider: 'test-provider' },
  isAborted: false,
  messages,
  metadata: { maxTokens: 4000, model: 'test-model' },
});

describe('SourceDeviceInjector', () => {
  it('tags each user message with the device it was sent from', async () => {
    const injector = new SourceDeviceInjector({ enabled: true });
    const result = await injector.process(
      createContext([
        {
          content: 'Read my desktop',
          metadata: { sourceDevice: { id: 'dev-1', name: 'Arvin "Mac"', platform: 'darwin' } },
          role: 'user',
        },
        { content: 'ok', role: 'assistant' },
        {
          content: 'Now on the laptop',
          metadata: { sourceDevice: { id: 'dev-2' } },
          role: 'user',
        },
      ]),
    );

    const first = result.messages[0].content as string;
    expect(first).toContain('Read my desktop');
    expect(first).toContain(
      '<sent_from_device id="dev-1" name="Arvin &quot;Mac&quot;" os="darwin" />',
    );
    expect(result.messages[2].content as string).toContain('<sent_from_device id="dev-2" />');
    expect(result.messages[1].content).toBe('ok');
  });

  it('leaves messages without a source device untouched', async () => {
    const injector = new SourceDeviceInjector({ enabled: true });
    const result = await injector.process(
      createContext([{ content: 'From the web', metadata: {}, role: 'user' }]),
    );
    expect(result.messages[0].content).toBe('From the web');
  });

  it('does nothing when disabled', async () => {
    const injector = new SourceDeviceInjector({ enabled: false });
    const result = await injector.process(
      createContext([{ content: 'Hi', metadata: { sourceDevice: { id: 'dev-1' } }, role: 'user' }]),
    );
    expect(result.messages[0].content).toBe('Hi');
  });
});
