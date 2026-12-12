// @vitest-environment node
import { Hono } from 'hono';
import { expect, it, vi } from 'vitest';

import { memoryExtractionWebhook } from './memoryExtraction';
import { memoryUserMemoryConsolidation } from './memoryUserMemoryConsolidation';
import { memoryUserMemoryPersonaUpdateWriting } from './memoryUserMemoryPersonaUpdateWriting';

const { trigger, config } = vi.hoisted(() => ({
  config: { webhook: { baseUrl: '' } },
  trigger: vi.fn().mockResolvedValue({ workflowRunId: 'fixture' }),
}));
vi.mock('@/envs/app', () => ({
  appEnv: { APP_URL: 'https://application.invalid', INTERNAL_APP_URL: 'http://localhost:3210' },
}));
vi.mock('@/server/globalConfig/parseMemoryExtractionConfig', () => ({
  parseMemoryExtractionConfig: () => config,
}));
vi.mock('@/server/services/memory/userMemory/persona/service', () => ({}));
vi.mock('@/database/server', () => ({}));
vi.mock('@/database/models/userMemory/consolidation', () => ({}));
vi.mock('@/server/services/memory/userMemory/extract', async () => ({
  ...(await import('@/server/services/memory/userMemory/extract/payload')),
  MemoryExtractionWorkflowService: {
    triggerProcessUsers: trigger,
    triggerPersonaUpdate: trigger,
    triggerConsolidation: trigger,
  },
}));

it.each(['', 'https://workflow.invalid'])(
  'uses the configured callback for all webhook jobs (%s)',
  async (baseUrl) => {
    config.webhook.baseUrl = baseUrl;
    const app = new Hono()
      .post('/extract', memoryExtractionWebhook)
      .post('/persona', memoryUserMemoryPersonaUpdateWriting)
      .post('/consolidate', memoryUserMemoryConsolidation);
    for (const path of ['/extract', '/persona', '/consolidate']) {
      trigger.mockClear();
      const result = await app.request('https://incoming.invalid' + path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'run',
          baseUrl: 'https://input.invalid',
          userIds: ['fixture'],
        }),
      });
      expect(result.status).toBe(202);
      const [job, destination] = trigger.mock.calls[0]!;
      expect(path === '/extract' ? job.baseUrl : destination).toBe(
        baseUrl || 'https://application.invalid',
      );
    }
  },
);
