/**
 * @vitest-environment node
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { desktopRoutes } from '@/spa/router/desktopRouter.config';

import { collectRoutePaths, runBootShellScope } from './bootShellScopeTestUtils';
import { isMainLayoutLocation } from './routeScope';

const html = readFileSync(path.resolve(__dirname, '../../../index.html'), 'utf8');

describe('index.html boot-shell scope', () => {
  it('draws the app shell from the first frame on home and chat', () => {
    for (const pathname of ['/', '/agent/agent-1', '/agent/agent-1/topic-1', '/group/group-1']) {
      expect(runBootShellScope(html, { pathname }).mode, pathname).toBe('expanded');
    }
  });

  // Any accepted path outside the main layout would flash a nav panel the
  // page never renders, the bug BootShell's own route scope guards against.
  it('accepts only paths that render the main layout', () => {
    const paths = [
      ...collectRoutePaths(desktopRoutes),
      '/onboarding',
      '/verify-im',
      '/acceptance/acc-1',
      '/acme/acceptance/acc-1',
    ];

    for (const pathname of paths) {
      if (runBootShellScope(html, { pathname }).mode) {
        expect(isMainLayoutLocation(desktopRoutes, pathname), pathname).toBe(true);
      }
    }
  });

  it('keeps the logo for pages outside home and chat', () => {
    for (const pathname of ['/settings', '/acceptance/acc-1', '/onboarding', '/agent']) {
      expect(runBootShellScope(html, { pathname }).mode, pathname).toBeUndefined();
    }
  });

  it('follows the stored nav panel width and visibility', () => {
    expect(runBootShellScope(html, { pathname: '/', status: { leftPanelWidth: 320 } })).toEqual({
      mode: 'expanded',
      navWidth: '320px',
    });
    expect(runBootShellScope(html, { pathname: '/', status: { showLeftPanel: false } })).toEqual({
      mode: 'collapsed',
    });
  });
});
