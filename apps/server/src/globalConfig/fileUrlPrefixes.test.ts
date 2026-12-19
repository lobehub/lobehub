import { afterEach, describe, expect, it, vi } from 'vitest';

const env = vi.hoisted(() => ({
  appEnv: {} as Record<string, unknown>,
  fileEnv: {} as Record<string, unknown>,
}));

vi.mock('@/envs/app', () => ({ appEnv: env.appEnv }));
vi.mock('@/envs/file', () => ({ fileEnv: env.fileEnv }));

const { getFileUrlPrefixes } = await import('./fileUrlPrefixes');

const setEnv = (app: Record<string, unknown>, file: Record<string, unknown>) => {
  for (const key of Object.keys(env.appEnv)) delete env.appEnv[key];
  for (const key of Object.keys(env.fileEnv)) delete env.fileEnv[key];
  Object.assign(env.appEnv, app);
  Object.assign(env.fileEnv, file);
};

describe('getFileUrlPrefixes', () => {
  afterEach(() => setEnv({}, {}));

  it('returns nothing when no URL is configured', () => {
    expect(getFileUrlPrefixes()).toEqual([]);
  });

  it('keeps the app origin, the public file domain and the bucket address', () => {
    setEnv(
      { APP_URL: 'https://app.example.com/some/path' },
      {
        S3_BUCKET: 'lobe',
        S3_ENDPOINT: 'https://s3.us-east-1.amazonaws.com',
        S3_PUBLIC_DOMAIN: 'https://files.example.com',
      },
    );

    expect(getFileUrlPrefixes()).toEqual([
      'https://app.example.com/',
      'https://files.example.com/',
      'https://lobe.s3.us-east-1.amazonaws.com/',
    ]);
  });

  it('keeps the /f/ file links on LOBEHUB_URL', () => {
    setEnv({ APP_URL: 'https://app.example.com', LOBEHUB_URL: 'https://lobehub.example.com/' }, {});

    expect(getFileUrlPrefixes()).toEqual([
      'https://app.example.com/',
      'https://lobehub.example.com/f/',
    ]);
  });

  it('keeps only the bucket path on a path-style endpoint', () => {
    setEnv(
      {},
      {
        S3_BUCKET: 'lobe',
        S3_ENABLE_PATH_STYLE: true,
        S3_ENDPOINT: 'http://localhost:9000',
      },
    );

    expect(getFileUrlPrefixes()).toEqual(['http://localhost:9000/lobe/']);
  });

  it('keeps only the bucket path of the public file domain on a path-style deployment', () => {
    setEnv(
      {},
      {
        S3_BUCKET: 'lobe',
        S3_ENABLE_PATH_STYLE: true,
        S3_ENDPOINT: 'http://localhost:9000',
        S3_PUBLIC_DOMAIN: 'https://s3.example.com',
      },
    );

    expect(getFileUrlPrefixes()).toEqual([
      'https://s3.example.com/lobe/',
      'http://localhost:9000/lobe/',
    ]);
  });

  it('keeps the path of the public file domain', () => {
    setEnv({}, { S3_PUBLIC_DOMAIN: 'https://cdn.example.com/lobe' });

    expect(getFileUrlPrefixes()).toEqual(['https://cdn.example.com/lobe/']);
  });

  it('skips values that are not http(s) URLs and drops duplicates', () => {
    setEnv(
      { APP_URL: 'https://app.example.com' },
      { S3_ENDPOINT: 'not a url', S3_BUCKET: 'lobe', S3_PUBLIC_DOMAIN: 'https://app.example.com' },
    );

    expect(getFileUrlPrefixes()).toEqual(['https://app.example.com/']);
  });
});
