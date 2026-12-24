import { expect, it, vi } from 'vitest';

const loaded = vi.hoisted(() => ({ fileType: false }));

vi.mock('file-type', () => {
  loaded.fileType = true;
  return { fileTypeFromBuffer: vi.fn() };
});

// `apps/auth` prerenders these pages with Node built-ins stubbed, so a static import that reaches
// `file-type` (such as the root of `@lobechat/utils`) fails its build and blocks every deploy.
it('keeps file-type out of the pages apps/auth prerenders', async () => {
  const pages = import.meta.glob([
    './*/index.tsx',
    './OAuth{Callback,Device}/**/*.tsx',
    '!./**/*.test.tsx',
  ]);
  expect(Object.keys(pages)).toContain('./SignIn/index.tsx');

  await Promise.all(Object.values(pages).map((load) => load()));

  expect(loaded.fileType).toBe(false);
}, 60_000);
