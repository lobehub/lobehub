import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  appEnv: {
    APP_URL: 'https://app.lobehub.com',
    EDGE_URL: undefined as string | undefined,
    LOBEHUB_URL: undefined as string | undefined,
  },
}));

vi.mock('@/envs/app', () => ({ appEnv: mocks.appEnv }));

const { getFileProxyUrl } = await import('./index');

describe('getFileProxyUrl', () => {
  afterEach(() => {
    mocks.appEnv.APP_URL = 'https://app.lobehub.com';
    mocks.appEnv.EDGE_URL = undefined;
    mocks.appEnv.LOBEHUB_URL = undefined;
  });

  it('prefers EDGE_URL over LOBEHUB_URL', () => {
    mocks.appEnv.EDGE_URL = 'https://edge.example.com/';
    mocks.appEnv.LOBEHUB_URL = 'https://lobehub.com';

    expect(getFileProxyUrl('file_1')).toBe('https://edge.example.com/f/file_1');
  });

  it('builds the link on APP_URL when LOBEHUB_URL is not set', () => {
    expect(getFileProxyUrl('file_1')).toBe('https://app.lobehub.com/f/file_1');
  });

  it('builds the link on LOBEHUB_URL when it is set', () => {
    mocks.appEnv.LOBEHUB_URL = 'https://lobehub.com';

    expect(getFileProxyUrl('file_1')).toBe('https://lobehub.com/f/file_1');
  });

  it('drops a trailing slash from the base', () => {
    mocks.appEnv.LOBEHUB_URL = 'https://lobehub.com/';

    expect(getFileProxyUrl('file_1')).toBe('https://lobehub.com/f/file_1');
  });
});
