import { describe, expect, it } from 'vitest';

import { mdxToMarkdown, readWrappedMarkdownFile } from './wrappedMarkdownFile';

const file = '---\ntitle: Remote view\ntags:\n  - devices\n---\n\n# Remote view\n\nBody **text**.';
const codeNode = (code: string, language = 'plain') => ({ code, language, type: 'code' });
const editorData = (...children: unknown[]) => ({ root: { children } });

describe('readWrappedMarkdownFile', () => {
  it('reads an MDX file whose fence language the editor replaced with `plain`', () => {
    expect(
      readWrappedMarkdownFile({
        editorData: editorData(codeNode(file), { children: [], type: 'paragraph' }),
        filename: 'remote-view.zh-CN.mdx',
      }),
    ).toEqual({
      body: '# Remote view\n\nBody **text**.',
      frontmatter: 'title: Remote view\ntags:\n  - devices',
    });
  });

  it('reads the fence of a document that has no editor data', () => {
    expect(
      readWrappedMarkdownFile({ content: `\`\`\`mdx\n${file}\n\`\`\`\n`, title: 'a.mdx' })?.body,
    ).toBe('# Remote view\n\nBody **text**.');
  });

  it('keeps the code blocks inside the file', () => {
    const code = '# Setup\n\n```bash\npnpm i\n```\n\nDone.';
    expect(
      readWrappedMarkdownFile({
        // What the editor exports for this block: the inner fences no longer pair up.
        content: '````markdown\n# Setup\n\n```bash\npnpm i\n````\n\nDone.\n\n```\n```\n',
        editorData: editorData(codeNode(code, 'markdown')),
        filename: 'setup.md',
      })?.body,
    ).toBe(code);
  });

  it.each([
    ['a file of another type', { editorData: editorData(codeNode(file)), filename: 'a.txt' }],
    ['a page without an extension', { editorData: editorData(codeNode(file)), title: 'Notes' }],
    ['a note that is one log', { editorData: editorData(codeNode('GET /a 200')), title: 'a.md' }],
    [
      'a note that is one script',
      { editorData: editorData(codeNode('# install\npnpm i', 'shell')), title: 'a.md' },
    ],
    [
      'a block with text after it',
      {
        editorData: editorData(codeNode(file), { children: [{ text: 'x' }], type: 'paragraph' }),
        title: 'a.md',
      },
    ],
    [
      'two blocks with text between them',
      { content: '```md\n# A\n```\n\ntext\n\n```md\n# B\n```', title: 'a.md' },
    ],
    ['an ordinary Markdown file', { content: '# A\n\ntext', title: 'a.md' }],
  ])('leaves %s alone', (_, document) => {
    expect(readWrappedMarkdownFile(document)).toBeUndefined();
  });
});

describe('mdxToMarkdown', () => {
  it('keeps the text around and inside components', () => {
    const mdx = `import { Callout } from '@lobehub/ui/mdx';

<Callout type={'info'}>
  Read **this** first.
</Callout>

<Image alt="Home" src="https://example.com/a.png" />

- after the image

<Cards>
  <Card
    title="Docs"
    href="/docs"
  >
    Nested text
  </Card>
</Cards>

<GenerateSecret envName="KEY" />
`;
    expect(
      mdxToMarkdown(mdx)
        .replaceAll(/\n{2,}/g, '\n\n')
        .trim(),
    ).toBe(`Read **this** first.

![Home](https://example.com/a.png)

- after the image

**[Docs](/docs)**

Nested text

\`<GenerateSecret />\``);
  });

  it('leaves code and prose as they are', () => {
    const text =
      'Use `<Image src="a" />` here.\n\n```tsx\nimport a from "a";\n<Card title="x" />\n```\n\nimport your data, a < B.';
    expect(mdxToMarkdown(text)).toBe(text);
  });
});
