import remarkParse from 'remark-parse';
import remarkRehype from 'remark-rehype';
import { unified } from 'unified';
import { describe, expect, it } from 'vitest';

import { rehypeExternalMedia } from './rehypeExternalMedia';

const isTrusted = (src: string) => src.startsWith('/') || src.startsWith('https://files.example');

const run = (tree: any) => {
  rehypeExternalMedia({ isTrusted })(tree);
  return tree;
};

/** The paragraph children of a one-paragraph markdown document, after the plugin. */
const toParagraph = (markdown: string) => {
  const processor = unified()
    .use(remarkParse)
    .use(remarkRehype)
    .use(rehypeExternalMedia, { isTrusted });
  const tree: any = processor.runSync(processor.parse(markdown));

  return tree.children.find((node: any) => node.tagName === 'p').children;
};

const element = (tagName: string, properties: Record<string, unknown>, children: any[] = []) => ({
  children,
  properties,
  tagName,
  type: 'element',
});

describe('rehypeExternalMedia', () => {
  it('replaces an image from another site with a placeholder', () => {
    const children = toParagraph(
      'Look: ![chart](https://collector.example.net/p.png?d=secret "Chart")',
    );

    expect(children[1]).toEqual({
      children: [],
      properties: {
        alt: 'chart',
        kind: 'image',
        src: 'https://collector.example.net/p.png?d=secret',
        title: 'Chart',
      },
      tagName: 'external-media',
      type: 'element',
    });
  });

  it('keeps images from trusted addresses', () => {
    const images = toParagraph('![a](/f/file-id) ![b](https://files.example/a.png)').filter(
      (node: any) => node.type === 'element',
    );

    expect(images.map((node: any) => [node.tagName, node.properties.src])).toEqual([
      ['img', '/f/file-id'],
      ['img', 'https://files.example/a.png'],
    ]);
  });

  it('holds back an image whose srcset points elsewhere', () => {
    const tree = run({
      children: [element('img', { src: '/f/a', srcSet: '/f/a 1x, https://evil.example/b 2x' })],
      type: 'root',
    });

    expect(tree.children[0].tagName).toBe('external-media');
  });

  it('loads a srcset-only image from its first candidate', () => {
    const tree = run({
      children: [element('img', { alt: 'a', srcSet: 'https://evil.example/a.png 1x' })],
      type: 'root',
    });

    expect(tree.children[0]).toMatchObject({
      properties: { alt: 'a', kind: 'image', src: 'https://evil.example/a.png' },
      tagName: 'external-media',
    });
  });

  it('holds back a picture whose source candidate points elsewhere', () => {
    const tree = run({
      children: [
        element('picture', {}, [
          element('source', { srcSet: 'https://evil.example/a.webp' }),
          element('img', { alt: 'a', src: '/f/a' }),
        ]),
      ],
      type: 'root',
    });

    expect(tree.children[0]).toMatchObject({
      properties: { alt: 'a', kind: 'image', src: '/f/a' },
      tagName: 'external-media',
    });
  });

  it('holds back a video whose source or poster points elsewhere', () => {
    const tree = run({
      children: [
        element('video', { controls: true, poster: '/f/poster' }, [
          element('source', { src: 'https://evil.example/v.mp4' }),
        ]),
        element('video', { poster: 'https://evil.example/poster.png', src: '/f/video' }),
      ],
      type: 'root',
    });

    expect(tree.children[0]).toMatchObject({
      properties: { kind: 'video', poster: '/f/poster', src: 'https://evil.example/v.mp4' },
      tagName: 'external-media',
    });
    expect(tree.children[1]).toMatchObject({
      properties: { kind: 'video', poster: 'https://evil.example/poster.png', src: '/f/video' },
      tagName: 'external-media',
    });
  });

  it('keeps a video when every address it fetches is trusted', () => {
    const tree = run({
      children: [element('video', { poster: '/f/poster', src: '/f/video' })],
      type: 'root',
    });

    expect(tree.children[0].tagName).toBe('video');
  });
});
