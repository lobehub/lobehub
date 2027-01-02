/**
 * @vitest-environment happy-dom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  ensureBuiltinToolSurfaces: vi.fn().mockResolvedValue(undefined),
  isOnboardingPathname: vi.fn().mockReturnValue(false),
  notifyRoutePreloadLocationChange: vi.fn(),
  purgeLegacySWRCache: vi.fn().mockResolvedValue(undefined),
  registerBuiltinToolExecutors: vi.fn(),
  setPostRenderReady: vi.fn(),
  shouldSkipRoutePreload: vi.fn().mockReturnValue(false),
  startConnectorInitialization: vi.fn(),
  startRoutePreload: vi.fn(),
}));

vi.mock('../atoms/app', () => ({
  setPostRenderReady: mocks.setPostRenderReady,
}));

vi.mock('@/store/tool/slices/builtin/executors', () => ({
  registerBuiltinToolExecutors: mocks.registerBuiltinToolExecutors,
}));

vi.mock('./connectors', () => ({
  startConnectorInitialization: mocks.startConnectorInitialization,
}));

vi.mock('./purgeLegacySWRCache', () => ({
  purgeLegacySWRCache: mocks.purgeLegacySWRCache,
}));

vi.mock('./routePreload', () => ({
  isOnboardingPathname: mocks.isOnboardingPathname,
  notifyRoutePreloadLocationChange: mocks.notifyRoutePreloadLocationChange,
  shouldSkipRoutePreload: mocks.shouldSkipRoutePreload,
  startRoutePreload: mocks.startRoutePreload,
}));

vi.mock('./toolSurfaces', () => ({
  ensureBuiltinToolSurfaces: mocks.ensureBuiltinToolSurfaces,
}));

describe('startPostRenderInitialization', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    vi.useFakeTimers();
    mocks.isOnboardingPathname.mockReturnValue(false);
    mocks.shouldSkipRoutePreload.mockReturnValue(false);

    Object.defineProperty(window, 'requestAnimationFrame', {
      configurable: true,
      value: undefined,
      writable: true,
    });
    Object.defineProperty(window, 'requestIdleCallback', {
      configurable: true,
      value: undefined,
      writable: true,
    });
    Object.defineProperty(window.navigator, 'connection', {
      configurable: true,
      value: undefined,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('runs post-render warmups without preloading builtin executors', async () => {
    const { startPostRenderInitialization } = await import('./postRender');

    startPostRenderInitialization();

    expect(mocks.startConnectorInitialization).not.toHaveBeenCalled();
    expect(mocks.ensureBuiltinToolSurfaces).not.toHaveBeenCalled();
    expect(mocks.setPostRenderReady).not.toHaveBeenCalled();
    expect(mocks.purgeLegacySWRCache).not.toHaveBeenCalled();

    await vi.runAllTimersAsync();

    expect(mocks.purgeLegacySWRCache).toHaveBeenCalledTimes(1);

    expect(mocks.registerBuiltinToolExecutors).not.toHaveBeenCalled();
    expect(mocks.ensureBuiltinToolSurfaces).toHaveBeenCalledTimes(1);
    expect(mocks.setPostRenderReady).toHaveBeenCalledWith(true);
    expect(mocks.startConnectorInitialization).toHaveBeenCalledTimes(1);
    expect(mocks.startRoutePreload).toHaveBeenCalledTimes(1);
  });

  it('starts post-render initialization only once', async () => {
    const { startPostRenderInitialization } = await import('./postRender');

    startPostRenderInitialization();
    startPostRenderInitialization();
    await vi.runAllTimersAsync();

    expect(mocks.registerBuiltinToolExecutors).not.toHaveBeenCalled();
    expect(mocks.ensureBuiltinToolSurfaces).toHaveBeenCalledTimes(1);
    expect(mocks.setPostRenderReady).toHaveBeenCalledTimes(1);
    expect(mocks.startConnectorInitialization).toHaveBeenCalledTimes(1);
    expect(mocks.startRoutePreload).toHaveBeenCalledTimes(1);
  });

  it('does not preload builtin tool surfaces when background preloading is disabled', async () => {
    mocks.shouldSkipRoutePreload.mockReturnValue(true);
    const { startPostRenderInitialization } = await import('./postRender');

    startPostRenderInitialization();
    await vi.runAllTimersAsync();

    expect(mocks.ensureBuiltinToolSurfaces).not.toHaveBeenCalled();
    expect(mocks.setPostRenderReady).toHaveBeenCalledWith(true);
    expect(mocks.startRoutePreload).toHaveBeenCalledTimes(1);
  });

  it('does not preload builtin tool surfaces on onboarding routes and resumes once leaving onboarding', async () => {
    mocks.isOnboardingPathname.mockImplementation(
      (pathname: string) => pathname === '/onboarding' || pathname.startsWith('/onboarding/'),
    );
    window.history.replaceState({}, '', '/onboarding');
    const { notifyPostRenderLocationChange, startPostRenderInitialization } =
      await import('./postRender');

    startPostRenderInitialization();
    await vi.runAllTimersAsync();

    expect(mocks.ensureBuiltinToolSurfaces).not.toHaveBeenCalled();
    expect(mocks.setPostRenderReady).toHaveBeenCalledWith(true);

    notifyPostRenderLocationChange('/');
    expect(mocks.notifyRoutePreloadLocationChange).toHaveBeenCalledWith('/');
    expect(mocks.ensureBuiltinToolSurfaces).toHaveBeenCalledTimes(1);

    // Subsequent navigations do not re-trigger builtin tool surface warmup
    notifyPostRenderLocationChange('/agent');
    expect(mocks.ensureBuiltinToolSurfaces).toHaveBeenCalledTimes(1);
  });
});
