import { parseSkillMarkdownFrontmatter } from './skillMarkdown';

const MARKDOWN_FILENAME = /\.(?:markdown|mdx?)$/i;
const MDX_FILENAME = /\.mdx$/i;
const WHOLE_FENCE = /^\s*(`{3,}|~{3,})[ \t]*([\w-]*)[^\n]*\n([\s\S]*)\n[ \t]*\1[ \t]*\s*$/;
const MARKDOWN_LANGUAGES = new Set(['markdown', 'md', 'mdx']);
// The editor stores `mdx`, like every language it does not know, as `plain`.
const UNKNOWN_LANGUAGES = new Set(['', 'plain', 'plaintext']);
const HEADING = /^ {0,3}#{1,6}[ \t]+\S/m;

interface WrappedMarkdownFileFields {
  content?: string | null;
  editorData?: unknown;
  filename?: string | null;
  title?: string | null;
}

export interface MarkdownFile {
  body: string;
  frontmatter?: string;
}

interface CodeBlock {
  code: string;
  language: string;
}

/** The code block a document consists of, when it holds nothing else. */
const readOnlyCodeBlock = ({
  content,
  editorData,
}: WrappedMarkdownFileFields): CodeBlock | undefined => {
  // The editor's own node first: its Markdown export breaks a block that contains fences itself.
  const children = (editorData as { root?: { children?: unknown } } | null | undefined)?.root
    ?.children;
  if (Array.isArray(children) && children.length > 0) {
    const blocks = children.filter(
      (node) => !(node?.type === 'paragraph' && !node.children?.length),
    );
    const [node] = blocks;
    if (blocks.length !== 1 || node?.type !== 'code' || typeof node.code !== 'string') return;
    return { code: node.code, language: node.language ?? '' };
  }

  const [, fence, language, code] = content?.match(WHOLE_FENCE) ?? [];
  // A closing fence further up means that the text goes on after the first block.
  if (!fence || code.split('\n').some((line) => line.trim() === fence)) return;
  return { code, language };
};

const MDX_TOKEN = new RegExp(
  [
    // Code, kept as it is: a fenced block, then an inline span.
    /^[ \t]*(?<fence>`{3,}|~{3,})[^\n]*\n[\s\S]*?^[ \t]*\k<fence>[ \t]*$/,
    /(?<tick>`+)(?!`)[^\n]*?[^\n`]\k<tick>(?!`)/,
    // A one-line `import` / `export`, dropped.
    /^(?<esm>import\s[^\n]*['"][^\n'"]+['"]|export\s+(?:const|default)\s[^\n]*);?[ \t]*$/,
    /<(?<closing>\/?)(?<name>[A-Z][\w.]*)(?<attributes>(?:\s+[\w-]+(?:=(?:"[^"]*"|'[^']*'|\{(?:[^{}]|\{[^{}]*\})*\}))?)*)\s*(?<selfClosing>\/?)>/,
  ]
    .map(({ source }) => source)
    .join('|'),
  'gm',
);

const readAttribute = (attributes: string, name: string): string | undefined => {
  const match = attributes.match(new RegExp(`(?:^|\\s)${name}=\\{?(?:"([^"]*)"|'([^']*)')`));
  return match?.[1] ?? match?.[2];
};

/**
 * MDX as Markdown, for reading. The components are not run: an agent or another member wrote them.
 * Left in, the editor drops a tag along with the text that follows it.
 */
export const mdxToMarkdown = (mdx: string): string => {
  let depth = 0;
  let result = '';
  let last = 0;
  // Formatters indent what a component holds, which Markdown reads as code.
  const dedent = (text: string) =>
    depth > 0 ? text.replaceAll(new RegExp(`^ {1,${depth * 2}}`, 'gm'), '') : text;

  for (const match of mdx.matchAll(MDX_TOKEN)) {
    const [token] = match;
    const { attributes = '', closing, esm, name, selfClosing } = match.groups ?? {};
    result += dedent(mdx.slice(last, match.index));
    last = match.index + token.length;

    if (!name) {
      if (!esm) result += dedent(token);
      continue;
    }
    if (closing) {
      depth = Math.max(0, depth - 1);
      continue;
    }

    const src = readAttribute(attributes, 'src');
    const title = readAttribute(attributes, 'title');
    const href = readAttribute(attributes, 'href');
    if (name === 'Image' && src) result += `![${readAttribute(attributes, 'alt') ?? ''}](${src})`;
    else if (title) result += (href ? `**[${title}](${href})**` : `**${title}**`) + '\n';
    else if (href ?? src) result += `<${href ?? src}>`;
    // Nothing to show for it: name it, so that the reader knows something is here.
    else if (selfClosing) result += `\`<${name} />\``;

    if (!selfClosing) depth += 1;
  }

  return result + dedent(mdx.slice(last));
};

/**
 * A Markdown file kept whole in one code block, ready to be read.
 *
 * Agents store `.md` / `.mdx` files this way on purpose: written as a document, the frontmatter
 * turns into dividers and paragraphs and JSX is lost. The block stays what is stored and edited.
 */
export const readWrappedMarkdownFile = (
  document: WrappedMarkdownFileFields,
): MarkdownFile | undefined => {
  const name = [document.filename, document.title].find(
    (value) => value && MARKDOWN_FILENAME.test(value),
  );
  if (!name) return;

  const block = readOnlyCodeBlock(document);
  if (!block) return;

  const { body, frontmatter } = parseSkillMarkdownFrontmatter(block.code);
  const language = block.language.toLowerCase();
  const isMarkdown =
    MARKDOWN_LANGUAGES.has(language) ||
    // A log or a directory tree in a note is a plain block too.
    (UNKNOWN_LANGUAGES.has(language) && (!!frontmatter || HEADING.test(body)));
  if (!isMarkdown) return;

  return { body: MDX_FILENAME.test(name) ? mdxToMarkdown(body) : body, frontmatter };
};
