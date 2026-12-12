// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

import { createGmailTaskRecommendationProvider } from './gmail';

/** @example Gmail evidence retains trusted subjects for source presentation. */
describe('createGmailTaskRecommendationProvider', () => {
  /** @example Duplicate search hits become one source with the connector-provided subject. */
  it('collects a subject alongside each unique Gmail source URL', async () => {
    const message = {
      id: 'message-1',
      labels: ['INBOX'],
      sourceUrl: 'gmail:thread:thread-1',
      subject: 'Your receipt from Comfy Org',
    };
    const searchMessages = vi.fn(async () => [message]);
    const provider = createGmailTaskRecommendationProvider();

    const result = await provider.collect({
      connectorData: {
        getGmailClient: vi.fn(async () => ({ searchMessages })),
      },
    } as never);

    expect(result.sources).toEqual([
      {
        subject: 'Your receipt from Comfy Org',
        type: 'gmail',
        url: 'gmail:thread:thread-1',
      },
    ]);
    expect(provider.guide.examples.length).toBeGreaterThan(0);
  });

  /** @example Subjectless sent mail does not crash Gmail signal collection. */
  it('handles subjectless Gmail messages without throwing', async () => {
    const searchMessages = vi.fn(async () => [
      {
        id: 'message-empty-subject',
        labels: ['SENT'],
        sourceUrl: 'gmail:thread:thread-empty',
        subject: undefined as unknown as string,
      },
    ]);
    const provider = createGmailTaskRecommendationProvider();

    const result = await provider.collect({
      connectorData: {
        getGmailClient: vi.fn(async () => ({ searchMessages })),
      },
    } as never);

    expect(result.signalCount).toBe(3);
    expect(result.sources).toEqual([{ type: 'gmail', url: 'gmail:thread:thread-empty' }]);
  });
});
