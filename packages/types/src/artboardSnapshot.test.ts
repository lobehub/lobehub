import { describe, expect, it } from 'vitest';

import { normalizeArtboardFilePath } from './artboardFiles';
import {
  artboardSnapshotKey,
  artboardSnapshotPath,
  extractArtboardCssRefs,
  extractArtboardHtmlRefs,
  isArtboardSnapshotPath,
  isArtboardSnapshotStale,
  resolveArtboardRef,
} from './artboardSnapshot';

describe('artboard snapshot paths', () => {
  it('names one file per page and width, which is a valid artboard path', () => {
    const path = artboardSnapshotPath('pages/home.html', 390.4, 844);

    expect(path).toMatch(/^\.snapshots\/[\da-f]{16}-home\.html\.390x844\.webp$/);
    expect(artboardSnapshotPath('pages/home.html', 390, 844)).toBe(path);
    expect(artboardSnapshotPath('other/home.html', 390, 844)).not.toBe(path);
    expect(normalizeArtboardFilePath(path)).toBe(path);
    expect(isArtboardSnapshotPath(path)).toBe(true);
    expect(isArtboardSnapshotPath('pages/home.html')).toBe(false);

    // A page path at the length limit still gets a valid, bounded snapshot path.
    const longSource = `${'d'.repeat(60)}/${'e'.repeat(60)}/${'f'.repeat(70)}.html`;
    expect(normalizeArtboardFilePath(longSource)).toBe(longSource);
    const longPath = artboardSnapshotPath(longSource, 1280, 2000);
    expect(normalizeArtboardFilePath(longPath)).toBe(longPath);
    expect(longPath.length).toBeLessThan(120);
    expect(artboardSnapshotKey('pages/home.html', 390, 844)).toBe('pages/home.html#390x844');
    expect(artboardSnapshotKey('pages/home.html', 390, 700)).not.toBe(
      artboardSnapshotKey('pages/home.html', 390, 844),
    );
  });
});

describe('resolveArtboardRef', () => {
  it('resolves relative references and drops ones that leave the artboard', () => {
    expect(resolveArtboardRef('pages/a/home.html', '../app.css?v=2#x')).toBe('pages/app.css');
    expect(resolveArtboardRef('home.html', './img/a%20b.png')).toBe('img/a b.png');
    expect(resolveArtboardRef('home.html', '../up.css')).toBeUndefined();
    for (const ref of [
      'https://cdn.x/a.css',
      '//cdn.x/a.css',
      '/abs.css',
      '#top',
      'data:image/png;base64,x',
    ])
      expect(resolveArtboardRef('home.html', ref)).toBeUndefined();
  });
});

describe('extractArtboardHtmlRefs', () => {
  it('collects attributes, srcset, inline url() and @import, once each', () => {
    const html = `<link rel=stylesheet href="app.css"><script src='app.js'></script>
      <img src="a.png" srcset="a.png 1x, a@2x.png 2x"><video poster="p.jpg"></video>
      <div style="background:url(bg.webp)"></div><style>@import "theme.css";</style>
      <a href="https://example.com">x</a>`;

    expect(extractArtboardHtmlRefs('pages/home.html', html).sort()).toEqual(
      ['app.css', 'app.js', 'a.png', 'a@2x.png', 'p.jpg', 'bg.webp', 'theme.css']
        .map((file) => `pages/${file}`)
        .sort(),
    );
  });

  it('collects stylesheet references relative to the stylesheet', () => {
    expect(
      extractArtboardCssRefs(
        'styles/app.css',
        `@import 'base.css'; body{background:url("../img/bg.png")}`,
      ),
    ).toEqual(['img/bg.png', 'styles/base.css']);
  });
});

describe('isArtboardSnapshotStale', () => {
  const entry = {
    fingerprint: { 'a.css': 'h2', 'home.html': 'h1', 'missing.png': '' },
    path: '.snapshots/home.html.390.webp',
  };
  const current = new Map([
    ['.snapshots/home.html.390.webp', 's'],
    ['a.css', 'h2'],
    ['home.html', 'h1'],
  ]);

  it('is fresh while every file it was taken from is unchanged', () => {
    expect(isArtboardSnapshotStale(entry, current)).toBe(false);
  });

  it('is stale when a file changed, appeared, or the screenshot is gone', () => {
    expect(isArtboardSnapshotStale(entry, new Map([...current, ['a.css', 'h3']]))).toBe(true);
    expect(isArtboardSnapshotStale(entry, new Map([...current, ['missing.png', 'h4']]))).toBe(true);
    const withoutShot = new Map(current);
    withoutShot.delete(entry.path);
    expect(isArtboardSnapshotStale(entry, withoutShot)).toBe(true);
  });
});
