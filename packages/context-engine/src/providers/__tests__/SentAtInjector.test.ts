import { describe, expect, it } from 'vitest';

import type { PipelineContext } from '../../types';
import { SentAtInjector } from '../SentAtInjector';

const createContext = (messages: any[]): PipelineContext => ({
  initialState: { messages: [], model: 'test-model', provider: 'test-provider' },
  isAborted: false,
  messages,
  metadata: { maxTokens: 4000, model: 'test-model' },
});

const stamp = (time: string) => ({ sentAt: { time, timezone: 'Asia/Shanghai' } });

describe('SentAtInjector', () => {
  it('tags each user message with its own persisted send time', async () => {
    const injector = new SentAtInjector({ enabled: true });
    const result = await injector.process(
      createContext([
        { content: 'Morning', metadata: stamp('2026-12-11T09:00:00+08:00'), role: 'user' },
        { content: 'ok', role: 'assistant' },
        { content: 'Next day', metadata: stamp('2026-12-12T00:30:00+08:00'), role: 'user' },
      ]),
    );

    expect(result.messages[0].content as string).toContain(
      '<sent_at time="2026-12-11T09:00:00+08:00" weekday="Friday" timezone="Asia/Shanghai" />',
    );
    expect(result.messages[2].content as string).toContain(
      '<sent_at time="2026-12-12T00:30:00+08:00" weekday="Saturday" timezone="Asia/Shanghai" />',
    );
    expect(result.messages[1].content).toBe('ok');
  });

  it('renders from the row, not the wall clock, so a replay reads the same', async () => {
    const messages = [
      { content: 'Hi', metadata: stamp('2026-12-11T09:00:00+08:00'), role: 'user' },
    ];
    const first = await new SentAtInjector({ enabled: true }).process(createContext(messages));
    const again = await new SentAtInjector({ enabled: true }).process(createContext(messages));
    expect(again.messages).toEqual(first.messages);
  });

  it('leaves messages without a stamp untouched', async () => {
    const injector = new SentAtInjector({ enabled: true });
    const result = await injector.process(
      createContext([{ content: 'Written before stamps existed', metadata: {}, role: 'user' }]),
    );
    expect(result.messages[0].content).toBe('Written before stamps existed');
  });

  it('does nothing when disabled', async () => {
    const injector = new SentAtInjector({ enabled: false });
    const result = await injector.process(
      createContext([
        { content: 'Hi', metadata: stamp('2026-12-11T09:00:00+08:00'), role: 'user' },
      ]),
    );
    expect(result.messages[0].content).toBe('Hi');
  });
});
