import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createLambdaContext } from '@/libs/trpc/lambda/context';
import { lambdaRouter } from '@/server/routers/lambda';

import { loadSpaBootstrap, SPA_BOOTSTRAP_TIMEOUT } from './bootstrap';

vi.mock('@/libs/trpc/lambda/context', () => ({ createLambdaContext: vi.fn() }));
vi.mock('@/server/routers/lambda', () => ({ lambdaRouter: { createCaller: vi.fn() } }));

const request = new Request('https://app.example.com/my-workspace');
const globalConfig = { serverConfig: {}, serverFeatureFlags: {} };

const mockCaller = (getUserState: () => Promise<unknown>) =>
  vi.mocked(lambdaRouter.createCaller).mockReturnValue({
    config: { getGlobalConfig: async () => globalConfig },
    user: { getUserState },
  } as unknown as ReturnType<typeof lambdaRouter.createCaller>);

describe('loadSpaBootstrap', () => {
  beforeEach(() => {
    vi.mocked(createLambdaContext).mockResolvedValue({ userId: 'user-1' } as Awaited<
      ReturnType<typeof createLambdaContext>
    >);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it('renders the signed-in user’s state and runtime config', async () => {
    mockCaller(async () => ({ preference: {}, settings: {} }));

    await expect(loadSpaBootstrap(request)).resolves.toEqual({
      globalConfig,
      userState: { preference: {}, settings: {}, userId: 'user-1' },
    });
  });

  it('renders nothing for a signed-out visitor', async () => {
    vi.mocked(createLambdaContext).mockResolvedValue({ userId: undefined } as Awaited<
      ReturnType<typeof createLambdaContext>
    >);

    await expect(loadSpaBootstrap(request)).resolves.toBeUndefined();
    expect(lambdaRouter.createCaller).not.toHaveBeenCalled();
  });

  it('ships the page without a bootstrap when the server is slower than the deadline', async () => {
    vi.useFakeTimers();
    mockCaller(() => new Promise(() => {}));

    const bootstrap = loadSpaBootstrap(request);
    await vi.advanceTimersByTimeAsync(SPA_BOOTSTRAP_TIMEOUT);

    await expect(bootstrap).resolves.toBeUndefined();
  });

  it('ships the page without a bootstrap when a procedure fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mockCaller(async () => {
      throw new Error('db down');
    });

    await expect(loadSpaBootstrap(request)).resolves.toBeUndefined();
  });
});
