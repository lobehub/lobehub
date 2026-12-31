// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { build } from 'vite';
import { afterAll, describe, expect, it } from 'vitest';

import { honoServerPlugins } from '../../../apps/server/viteNodeServer.config';
import zhAuth from '../../../locales/zh-CN/auth.json';
import zhMetadata from '../../../locales/zh-CN/metadata.json';

const serverRoot = path.resolve(import.meta.dirname, '../../../apps/server');
const outDir = mkdtempSync(path.join(tmpdir(), 'server-translation-'));

afterAll(() => rmSync(outDir, { force: true, recursive: true }));

// Vitest resolves path aliases in dynamic imports that the server bundle leaves as is, so the
// module is built the way the server build does and then run by plain Node.
const runBundled = (ns: string, locale: string, key: string) => {
  const bundle = pathToFileURL(path.join(outDir, 'serverTranslation.mjs')).href;
  const script = [
    `const { translation } = await import(${JSON.stringify(bundle)});`,
    `const { t } = await translation(${JSON.stringify(ns)}, ${JSON.stringify(locale)});`,
    `process.stdout.write(t(${JSON.stringify(key)}, { appName: 'LobeHub' }));`,
  ].join('\n');

  return execFileSync(process.execPath, ['--input-type=module', '-e', script], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
};

describe('server translation in the server bundle', () => {
  it('reads the requested locale for the SPA HTML metadata', async () => {
    await build({
      build: {
        emptyOutDir: true,
        minify: false,
        outDir,
        rollupOptions: {
          input: {
            serverTranslation: path.resolve(import.meta.dirname, 'serverTranslation.ts'),
          },
          output: { chunkFileNames: 'chunks/[name]-[hash].mjs', entryFileNames: '[name].mjs' },
        },
        ssr: true,
        target: 'node24',
      },
      configFile: false,
      logLevel: 'silent',
      plugins: honoServerPlugins(),
      root: serverRoot,
      ssr: { noExternal: true },
    });

    expect(runBundled('metadata', 'zh-CN', 'chat.title')).toBe(
      zhMetadata['chat.title'].replace('{{appName}}', 'LobeHub'),
    );
    expect(runBundled('auth', 'zh-CN', 'betterAuth.signin.emailStep.title')).toBe(
      zhAuth['betterAuth.signin.emailStep.title'],
    );
    expect(runBundled('metadata', 'en-US', 'chat.title')).toBe(
      'LobeHub · Agent teammates that grow with you',
    );
  }, 180_000);
});
