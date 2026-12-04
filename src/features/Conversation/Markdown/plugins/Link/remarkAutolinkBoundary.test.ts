import { remark } from 'remark';
import remarkCjkFriendly from 'remark-cjk-friendly';
import remarkGfm from 'remark-gfm';
import remarkHtml from 'remark-html';
import { describe, expect, it } from 'vitest';

import { remarkAutolinkBoundary } from './remarkAutolinkBoundary';

const render = (md: string) =>
  String(
    remark()
      .use(remarkCjkFriendly)
      .use(remarkGfm, { singleTilde: false })
      .use(remarkAutolinkBoundary)
      .use(remarkHtml)
      .processSync(md),
  );

const PR = 'https://github.com/lobehub-biz/lobe-admin/pull/866';
const link = (u: string) => `<a href="${u}">${u}</a>`;

describe('remarkAutolinkBoundary', () => {
  it.each([
    ['，头提交 de2d94e', '，头提交 de2d94e'],
    ['。', '。'],
    ['、下一项', '、下一项'],
    ['；然后', '；然后'],
    ['：说明', '：说明'],
    ['！', '！'],
    ['？', '？'],
    ['）后面', '）后面'],
    ['”后面', '”后面'],
    ['」后面', '」后面'],
    ['头提交', '头提交'],
  ])('cuts the GitHub PR link before %s', (suffix) => {
    expect(render(`${PR}${suffix}`)).toBe(`<p>${link(PR)}${suffix}</p>\n`);
  });

  it('cuts the issue, commit and blob links', () => {
    for (const u of [
      'https://github.com/a/b/issues/12',
      'https://github.com/a/b/commit/de2d94e0f1',
      'https://github.com/a/b/blob/main/src/a_b.ts#L10-L20',
    ]) {
      expect(render(`见${u}，谢谢`)).toBe(`<p>见${link(u)}，谢谢</p>\n`);
    }
  });

  it('keeps half-width scenarios intact', () => {
    expect(render(`See ${PR}.`)).toBe(`<p>See ${link(PR)}.</p>\n`);
    expect(render(`See ${PR}, ok`)).toBe(`<p>See ${link(PR)}, ok</p>\n`);
    expect(render(`(${PR})`)).toBe(`<p>(${link(PR)})</p>\n`);
    expect(render(`${PR} 后面`)).toBe(`<p>${link(PR)} 后面</p>\n`);
    expect(render('https://example.com/a_b_(c)?q=1&b=2#top')).toContain(
      'href="https://example.com/a_b_(c)?q=1&#x26;b=2#top"',
    );
  });

  it('handles URLs wrapped in full-width parentheses and mixed text', () => {
    expect(render(`（${PR}）`)).toBe(`<p>（${link(PR)}）</p>\n`);
    expect(render(`链接：${PR}。`)).toBe(`<p>链接：${link(PR)}。</p>\n`);
  });

  it('keeps explicit and angle-bracket links as written', () => {
    expect(render('[文档](https://example.com/中文)')).toContain(
      'href="https://example.com/%E4%B8%AD%E6%96%87"',
    );
    expect(render('<https://example.com/a>')).toBe(
      '<p><a href="https://example.com/a">https://example.com/a</a></p>\n',
    );
  });

  it('does not touch a URL without a host before the boundary', () => {
    expect(render('https://，')).not.toContain('<a');
  });
});
