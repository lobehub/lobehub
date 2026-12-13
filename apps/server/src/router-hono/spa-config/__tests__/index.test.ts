// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

import app from '../index';

const mocks = vi.hoisted(() => ({
  buildAnalyticsConfig: vi.fn(() => ({ google: { measurementId: 'G-1' } })),
  getServerFeatureFlagsValue: vi.fn(() => ({ enableDevDock: false })),
  getServerGlobalConfig: vi.fn(async () => ({ enableBusinessFeatures: true })),
}));

vi.mock('@/libs/spaHtml/analytics', () => ({
  buildAnalyticsConfig: mocks.buildAnalyticsConfig,
}));

vi.mock('@/config/featureFlags', () => ({
  getServerFeatureFlagsValue: mocks.getServerFeatureFlagsValue,
}));

vi.mock('@/server/globalConfig', () => ({
  getServerGlobalConfig: mocks.getServerGlobalConfig,
}));

vi.mock('@/envs/app', () => ({
  appEnv: {
    MARKET_BASE_URL: 'https://market.test',
    MARKET_SKILL_INSTALL_BASE_URL: 'https://skills.test',
  },
}));

vi.mock('@/envs/file', () => ({ fileEnv: { NEXT_PUBLIC_S3_FILE_PATH: 'files' } }));

vi.mock('@/envs/python', () => ({
  pythonEnv: {
    NEXT_PUBLIC_PYODIDE_INDEX_URL: 'https://pyodide.test',
    NEXT_PUBLIC_PYODIDE_PIP_INDEX_URL: 'https://pip.test',
  },
}));

describe('GET /webapi/spa-config', () => {
  it('serves the main SPA shell config without the per-variant isMobile flag', async () => {
    const res = await app.request('/webapi/spa-config');

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      analyticsConfig: { google: { measurementId: 'G-1' } },
      clientEnv: {
        marketBaseUrl: 'https://market.test',
        marketSkillInstallBaseUrl: 'https://skills.test',
        pyodideIndexUrl: 'https://pyodide.test',
        pyodidePipIndexUrl: 'https://pip.test',
        s3FilePath: 'files',
      },
      config: { enableBusinessFeatures: true },
      featureFlags: { enableDevDock: false },
    });
    expect(mocks.buildAnalyticsConfig).toHaveBeenCalledWith({ desktop: true });
  });

  it('lets the edge cache it briefly, since the config is the same for every caller', async () => {
    const res = await app.request('/webapi/spa-config');

    expect(res.headers.get('Cache-Control')).toBe(
      'public, max-age=0, s-maxage=60, stale-while-revalidate=600',
    );
  });

  it('only answers GET', async () => {
    const res = await app.request('/webapi/spa-config', { method: 'POST' });

    expect(res.status).toBe(404);
  });
});
