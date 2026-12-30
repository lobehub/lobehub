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

interface MdxComponent {
  /** Indentation shared by the lines it holds itself. */
  content: number;
  /** Indentation of the line its tag is on. */
  indent: number;
}

/** Every component that holds something, by where its opening tag starts. */
const readComponents = (mdx: string, tokens: RegExpExecArray[]): Map<number, MdxComponent> => {
  const components = new Map<number, MdxComponent>();
  const open: MdxComponent[] = [];
  const lines = [...mdx.matchAll(/^[ \t]*(?=\S)/gm)].map((line) => ({
    indent: line[0].length,
    start: line.index + line[0].length,
  }));
  let line = 0;

  const readLines = (until: number) => {
    const component = open.at(-1);
    for (; line < lines.length && lines[line].start < until; line++)
      if (component) component.content = Math.min(component.content, lines[line].indent);
  };

  for (const { 0: token, groups, index } of tokens) {
    if (!groups?.name) continue;

    readLines(index);
    // The line a closing tag starts is laid out like the opening one, not like the content.
    if (groups.closing && lines[line]?.start === index) line++;
    if (groups.closing) open.pop();
    readLines(index + 1);
    // Attributes on lines of their own.
    while (lines[line]?.start < index + token.length) line++;
    if (groups.closing || groups.selfClosing) continue;

    const lineStart = mdx.lastIndexOf('\n', index - 1) + 1;
    const component = {
      content: Number.POSITIVE_INFINITY,
      indent: mdx.slice(lineStart, index).match(/^[ \t]*/)![0].length,
    };
    components.set(index, component);
    open.push(component);
  }

  return components;
};

/**
 * MDX as Markdown, for reading. The components are not run: an agent or another member wrote them.
 * Left in, the editor drops a tag along with the text that follows it.
 */
export const mdxToMarkdown = (mdx: string): string => {
  const tokens = [...mdx.matchAll(MDX_TOKEN)];
  const components = readComponents(mdx, tokens);
  /** Indentation to take off, for each component that is open. */
  const removed: number[] = [];
  let result = '';
  let last = 0;
  // Formatters indent what a component holds, which Markdown reads as code. Only that shared
  // indentation goes: a nested list or a code example keeps its own.
  const dedent = (start: number, end: number) => {
    const text = mdx.slice(start, end);
    const width = removed.at(-1);
    if (!width) return text;
    const pattern = new RegExp(`^[ \\t]{1,${width}}`, 'gm');
    return text.replaceAll(pattern, (indent, offset: number) =>
      // What follows a tag is not the start of a line.
      offset > 0 || start === 0 || mdx[start - 1] === '\n' ? '' : indent,
    );
  };

  for (const match of tokens) {
    const [token] = match;
    const { attributes = '', closing, esm, name, selfClosing } = match.groups ?? {};
    result += dedent(last, match.index);
    last = match.index + token.length;

    if (!name) {
      if (!esm) result += dedent(match.index, last);
      continue;
    }
    if (closing) {
      removed.pop();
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

    const component = components.get(match.index);
    if (!component) continue;
    // The content moves to where its component's tag ends up, which can be inside a list item.
    const indent = Math.max(0, component.indent - (removed.at(-1) ?? 0));
    removed.push(Number.isFinite(component.content) ? Math.max(0, component.content - indent) : 0);
  }

  return result + dedent(last, mdx.length);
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
