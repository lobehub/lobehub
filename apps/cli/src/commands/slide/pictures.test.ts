import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { readPage, uploadPictures, uploadPicturesIn, withPictures } from './pictures';

let folder: string;
const upload = vi.fn(async (file: string) => `file_${path.parse(file).name.replaceAll(/\W/g, '')}`);

beforeEach(() => {
  folder = fs.mkdtempSync(path.join(os.tmpdir(), 'lh-slide-'));
  fs.mkdirSync(path.join(folder, 'img'));
  for (const name of ['logo.png', 'img/my chart.png', 'img/bg.webp', 'notes.txt']) {
    fs.writeFileSync(path.join(folder, name), name);
  }
  upload.mockClear();
});

afterEach(() => fs.rmSync(folder, { force: true, recursive: true }));

describe('uploadPictures', () => {
  it('names local pictures by file id, once per file, and leaves everything else', async () => {
    const html = [
      '<img class="a" src="logo.png"><img src=\'./logo.png\'>',
      '<img src="img/my%20chart.png">',
      '<div style="background:url(img/bg.webp)"></div>',
      '<img src="file_kept"><img src="{{picture}}"><img src="https://example.com/logo.png">',
      '<path fill="url(#gradient)"/><p>src="logo.png"</p>',
    ].join('\n');

    expect(await uploadPictures(html, folder, upload)).toBe(
      [
        '<img class="a" src="file_logo"><img src="file_logo">',
        '<img src="file_mychart">',
        '<div style="background:url(file_bg)"></div>',
        '<img src="file_kept"><img src="{{picture}}"><img src="https://example.com/logo.png">',
        '<path fill="url(#gradient)"/><p>src="logo.png"</p>',
      ].join('\n'),
    );
  });

  it('reads attributes as a browser does', async () => {
    const html =
      '<img src=logo.png><img alt="x > y" SRC="logo.png"><img alt=\' src="gone.png" \' data-src="gone.png">';
    expect(await uploadPictures(html, folder, upload)).toBe(
      '<img src="file_logo"><img alt="x > y" SRC="file_logo"><img alt=\' src="gone.png" \' data-src="gone.png">',
    );
  });

  it('leaves the words of a slide alone', async () => {
    const words = '<p title="url(gone.png)">Write url(gone.png) or url(logo.png)</p>';
    expect(await uploadPictures(words, folder, upload)).toBe(words);
    expect(await uploadPicturesIn({ slots: { title: 'url(gone.png)' } }, folder, upload)).toEqual({
      slots: { title: 'url(gone.png)' },
    });
    expect(upload).not.toHaveBeenCalled();

    const page = `<style media="all">.a{background:url('logo.png')}</style><p style='color:red;background:url("img/bg.webp")'>`;
    expect(await uploadPictures(page, folder, upload)).toBe(
      `<style media="all">.a{background:url(file_logo)}</style><p style="color:red;background:url(file_bg)">`,
    );
  });

  it('reads and keeps the characters HTML spells out', async () => {
    fs.writeFileSync(path.join(folder, 'a&b.png'), 'x');
    expect(
      await uploadPictures(
        '<img src="a&amp;b.png"><p style="font-family:&quot;Inter&quot;;background:url(&quot;logo.png&quot;)"><b style="font-family:&#39;Inter&#x27;">',
        folder,
        upload,
      ),
    ).toBe(
      '<img src="file_ab"><p style="font-family:&quot;Inter&quot;;background:url(file_logo)"><b style="font-family:&#39;Inter&#x27;">',
    );
  });

  it('skips what is commented out', async () => {
    const html = '<!-- <img src="gone.png"> <style>p{background:url(gone.png)}</style> -->';
    expect(await uploadPictures(`${html}<img src="logo.png">`, folder, upload)).toBe(
      `${html}<img src="file_logo">`,
    );
    const css = `/* background:url(gone.png) */ p::after{content:"Use url(gone.png)"}`;
    expect(
      await uploadPictures(`${css} p{background:url("logo.png")}`, folder, upload, 'css'),
    ).toBe(`${css} p{background:url(file_logo)}`);
  });

  it('finds the file of a picture with a query or a fragment after its name', async () => {
    fs.writeFileSync(path.join(folder, 'a#b.png'), 'x');
    const html = [
      '<img src="logo.png?v=1"><img src="img/my%20chart.png#top">',
      '<p style="background:url(img/bg.webp?v=2#x)">',
      '<img src="a%23b.png?v=1"><img src="a#b.png">',
    ].join('\n');
    expect(await uploadPictures(html, folder, upload)).toBe(
      [
        '<img src="file_logo"><img src="file_mychart">',
        '<p style="background:url(file_bg)">',
        '<img src="file_ab"><img src="file_ab">',
      ].join('\n'),
    );
    await expect(uploadPictures('<img src="notes.txt?a=.png">', folder, upload)).rejects.toThrow(
      'Not a picture',
    );
  });

  it('takes absolute paths', async () => {
    const file = path.join(folder, 'logo.png');
    expect(await uploadPictures(`<img src="${file}">`, os.tmpdir(), upload)).toBe(
      '<img src="file_logo">',
    );
  });

  it('uploads nothing when one of the pictures is wrong', async () => {
    await expect(
      uploadPictures('<img src="logo.png"><img src="gone.png">', folder, upload),
    ).rejects.toThrow(`Picture not found: ${path.join(folder, 'gone.png')}`);
    await expect(
      uploadPictures('<img src="logo.png"><img src="notes.txt">', folder, upload),
    ).rejects.toThrow('Not a picture a slide can hold');
    expect(upload).not.toHaveBeenCalled();
  });
});

describe('uploadPicturesIn', () => {
  it('looks into HTML and CSS only', async () => {
    const markup = '<img src="logo.png">';
    expect(
      await uploadPicturesIn(
        {
          components: { card: markup },
          css: 'body{background:url("logo.png")}',
          layouts: [{ html: markup, name: 'page' }],
          slides: [{ notes: markup, slots: { title: markup }, title: 'url(logo.png)' }],
        },
        folder,
        upload,
      ),
    ).toEqual({
      components: { card: '<img src="file_logo">' },
      css: 'body{background:url(file_logo)}',
      layouts: [{ html: '<img src="file_logo">', name: 'page' }],
      slides: [
        { notes: markup, slots: { title: '<img src="file_logo">' }, title: 'url(logo.png)' },
      ],
    });
  });
});

describe('withPictures', () => {
  const deck = (last: string) => ({
    slides: [{ html: '<img src="logo.png">' }, { html: `<img src="${last}">` }],
  });

  it('uploads nothing when a later field is wrong, and each file once', async () => {
    const prepare = (last: string) =>
      withPictures(upload, (send) => uploadPicturesIn(deck(last), folder, send));
    await expect(prepare('gone.png')).rejects.toThrow('Picture not found');
    expect(upload).not.toHaveBeenCalled();
    expect(await prepare('./logo.png')).toEqual({
      slides: [{ html: '<img src="file_logo">' }, { html: '<img src="file_logo">' }],
    });
    expect(upload).toHaveBeenCalledTimes(1);
  });
});

describe('readPage', () => {
  it('writes local stylesheets into the page, with their pictures', async () => {
    fs.writeFileSync(path.join(folder, 'img/main.css'), '.a{background:url(bg.webp)}');
    fs.writeFileSync(
      path.join(folder, 'page.html'),
      '<link rel="icon" href="logo.png"><link href="img/main.css" rel="stylesheet"><link rel="stylesheet" href="https://fonts.example.com/a.css"><p>Hi</p>',
    );
    expect(await readPage(path.join(folder, 'page.html'), upload)).toBe(
      '<link rel="icon" href="logo.png"><style>.a{background:url(file_bg)}</style><link rel="stylesheet" href="https://fonts.example.com/a.css"><p>Hi</p>',
    );
  });

  it('takes links without quotes, and skips those commented out', async () => {
    fs.writeFileSync(path.join(folder, 'theme.css'), 'p{color:red}');
    fs.writeFileSync(
      path.join(folder, 'page.html'),
      '<!-- <link rel="stylesheet" href="gone.css"> --><link rel=stylesheet href=theme.css>',
    );
    expect(await readPage(path.join(folder, 'page.html'), upload)).toBe(
      '<!-- <link rel="stylesheet" href="gone.css"> --><style>p{color:red}</style>',
    );
  });

  it('leaves out a stylesheet for print or some widths only', async () => {
    fs.writeFileSync(path.join(folder, 'a.css'), 'p{color:red}');
    fs.writeFileSync(
      path.join(folder, 'page.html'),
      '<link rel="stylesheet" media="print" href="a.css"><link rel="stylesheet" media="screen" href="a.css">',
    );
    expect(await readPage(path.join(folder, 'page.html'), upload)).toBe(
      '<link rel="stylesheet" media="print" href="a.css"><style>p{color:red}</style>',
    );
  });

  it('takes a stylesheet with a query after its name', async () => {
    fs.writeFileSync(path.join(folder, 'deck.css'), '.a{background:url(logo.png?v=1)}');
    fs.writeFileSync(path.join(folder, 'page.html'), '<link rel="stylesheet" href="deck.css?v=3">');
    expect(await readPage(path.join(folder, 'page.html'), upload)).toBe(
      '<style>.a{background:url(file_logo)}</style>',
    );
  });

  it('says which stylesheet is missing', async () => {
    fs.writeFileSync(path.join(folder, 'page.html'), '<link rel="stylesheet" href="no.css">');
    await expect(readPage(path.join(folder, 'page.html'), upload)).rejects.toThrow(
      `Stylesheet not found: ${path.join(folder, 'no.css')}`,
    );
  });
});
