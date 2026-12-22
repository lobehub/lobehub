import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mockQstashClientConfigs: unknown[] = [];
const mockWorkflowClientConfigs: unknown[] = [];

vi.mock('@upstash/qstash', () => ({
  Client: class {
    constructor(config: unknown) {
      mockQstashClientConfigs.push(config);
    }
  },
  Receiver: class {},
}));

vi.mock('@upstash/workflow', () => ({
  Client: class {
    constructor(config: unknown) {
      mockWorkflowClientConfigs.push(config);
    }
  },
}));

describe('qstash endpoint selection', () => {
  beforeEach(() => {
    vi.resetModules();
    mockQstashClientConfigs.length = 0;
    mockWorkflowClientConfigs.length = 0;
    process.env.QSTASH_TOKEN = 'test-qstash-token';
  });

  afterEach(() => {
    delete process.env.QSTASH_TOKEN;
    delete process.env.QSTASH_URL;
  });

  // Regression: the shared clients were built without `baseUrl`, so a run created through
  // `QSTASH_URL` had its step continuations published to the default endpoint and stayed at
  // `RUN_STARTED` with only the `init` step done. See #16636 / #15497.
  it('gives the trigger and the serve client the configured endpoint', async () => {
    process.env.QSTASH_URL = 'http://127.0.0.1:8080';

    await import('./index');

    expect(mockQstashClientConfigs).toEqual([
      expect.objectContaining({ baseUrl: 'http://127.0.0.1:8080' }),
    ]);
    expect(mockWorkflowClientConfigs).toEqual([
      expect.objectContaining({ baseUrl: 'http://127.0.0.1:8080' }),
    ]);
  });

  it('leaves the endpoint to the SDK default when QSTASH_URL is absent', async () => {
    delete process.env.QSTASH_URL;

    await import('./index');

    expect(mockQstashClientConfigs[0]).not.toHaveProperty('baseUrl');
    expect(mockWorkflowClientConfigs[0]).not.toHaveProperty('baseUrl');
  });
});
