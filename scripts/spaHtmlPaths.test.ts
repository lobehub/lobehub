import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import packageJson from '../package.json';
import {
  requireMobileHtmlPath,
  requireWorkbenchHtmlPath,
  resolveWorkbenchHtmlPath,
} from './spaHtmlPaths';

const testRoots: string[] = [];

afterEach(() => {
  for (const root of testRoots.splice(0)) rmSync(root, { force: true, recursive: true });
});

describe('resolveWorkbenchHtmlPath', () => {
  it('prefers dist/workbench/index.workbench.html when both files exist', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'spa-html-workbench-'));
    testRoots.push(root);

    mkdirSync(path.join(root, 'dist/workbench'), { recursive: true });
    writeFileSync(path.join(root, 'dist/workbench/index.workbench.html'), 'preferred');
    writeFileSync(path.join(root, 'dist/workbench/index.html'), 'fallback');

    expect(resolveWorkbenchHtmlPath(root)).toBe(
      path.resolve(root, 'dist/workbench/index.workbench.html'),
    );
  });

  it('falls back to dist/workbench/index.html', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'spa-html-workbench-fallback-'));
    testRoots.push(root);

    mkdirSync(path.join(root, 'dist/workbench'), { recursive: true });
    writeFileSync(path.join(root, 'dist/workbench/index.html'), 'fallback');

    expect(resolveWorkbenchHtmlPath(root)).toBe(path.resolve(root, 'dist/workbench/index.html'));
  });

  it('returns undefined when the Workbench HTML is missing', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'spa-html-workbench-missing-'));
    testRoots.push(root);

    expect(resolveWorkbenchHtmlPath(root)).toBeUndefined();
  });
});

describe('requireWorkbenchHtmlPath', () => {
  it('throws when the Workbench HTML is missing', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'spa-html-workbench-required-'));
    testRoots.push(root);

    expect(() => requireWorkbenchHtmlPath(root)).toThrow(/Workbench SPA build is required/);
  });
});

describe('requireMobileHtmlPath', () => {
  it('finds the mobile page of this build', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'spa-html-mobile-'));
    testRoots.push(root);

    mkdirSync(path.join(root, 'dist/mobile'), { recursive: true });
    writeFileSync(path.join(root, 'dist/mobile/index.mobile.html'), 'mobile');

    expect(requireMobileHtmlPath(root)).toBe(path.resolve(root, 'dist/mobile/index.mobile.html'));
  });

  // #18769: a template from an older build named files the CDN no longer had, so
  // every phone got a blank page while the build itself passed.
  it('fails the build when the mobile SPA was not built', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'spa-html-mobile-required-'));
    testRoots.push(root);

    expect(() => requireMobileHtmlPath(root)).toThrow(/Mobile SPA build is required/);
  });

  it.each(['build', 'build:docker'] as const)('builds the mobile SPA in `%s`', (script) => {
    expect(packageJson.scripts[script]).toMatch(/build:spa:mobile\b.*build:spa:copy\b/);
  });
});
