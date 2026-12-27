import { describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ getMeter: vi.fn() }));

vi.mock('@opentelemetry/api', () => ({
  diag: { error: vi.fn() },
  metrics: { getMeter: mocks.getMeter },
}));

describe('managed device wake metric initialization', () => {
  it('does not bind instruments on module import before OTEL registration', async () => {
    expect(mocks.getMeter).not.toHaveBeenCalled();

    await import('.');

    expect(mocks.getMeter).not.toHaveBeenCalled();
  }, 15_000);
});
