import { CodePlugin, CommonPlugin, Kernel, MarkdownPlugin } from '@lobehub/editor';
import {
  $createParagraphNode,
  $createTextNode,
  $getRoot,
  $getSelection,
  $isElementNode,
  $isRangeSelection,
  type LexicalEditor,
  type LexicalNode,
} from 'lexical';
import { describe, expect, it } from 'vitest';

import { LineFeedPlugin, type LineFeedPluginOptions } from './LineFeedPlugin';

const createInput = (options?: LineFeedPluginOptions) => {
  const kernel = new Kernel();
  kernel.registerPlugins([CommonPlugin, MarkdownPlugin, CodePlugin]);
  kernel.registerPlugin(LineFeedPlugin, options);
  kernel.initNodeEditor();
  return { kernel, lexical: kernel.getLexicalEditor()! };
};

const update = (editor: LexicalEditor, fn: () => void) => editor.update(fn, { discrete: true });

const describeNode = (node: LexicalNode) =>
  node.getType() === 'text' ? node.getTextContent() : `<${node.getType()}>`;

/** The first paragraph's children: a text as itself, any other node as its type. */
const line = (editor: LexicalEditor) =>
  editor.getEditorState().read(() => {
    const paragraph = $getRoot().getFirstChild();
    return $isElementNode(paragraph) ? paragraph.getChildren().map(describeNode) : [];
  });

/** What a voice input or text expansion tool does: the whole text goes into one text node. */
const inject = (editor: LexicalEditor, text: string) =>
  update(editor, () => {
    const node = $createTextNode(text);
    $getRoot().clear().append($createParagraphNode().append(node));
    node.selectEnd();
  });

const loadDraftWithLineFeed = async ({ kernel, lexical }: ReturnType<typeof createInput>) => {
  inject(lexical, '其实你现在说的是');
  const draft = JSON.stringify(kernel.getDocument('json')).replace('说的是', String.raw`说的是\n`);
  kernel.setDocument('json', JSON.parse(draft));
  await Promise.resolve();
};

describe('LineFeedPlugin', () => {
  it('turns a line feed that ends an injected text into a line break, with the caret after it', () => {
    const { lexical } = createInput();
    inject(lexical, '其实你现在说的是\n');
    expect(line(lexical)).toEqual(['其实你现在说的是', '<linebreak>']);

    update(lexical, () => {
      const selection = $getSelection();
      if ($isRangeSelection(selection)) selection.insertText('下一行');
    });
    expect(line(lexical)).toEqual(['其实你现在说的是', '<linebreak>', '下一行']);
  });

  it('keeps every line of the text', () => {
    const { lexical } = createInput();
    inject(lexical, '一\n\n二');
    expect(line(lexical)).toEqual(['一', '<linebreak>', '<linebreak>', '二']);
  });

  it('leaves the text alone while an input method is composing', () => {
    const { lexical } = createInput();
    lexical._compositionKey = 'composing';
    inject(lexical, '是shi\n');
    expect(line(lexical)).toEqual(['是shi\n']);
  });

  it('mends a restored draft that was saved with one', async () => {
    const input = createInput({ mendLoadedDocument: true });
    await loadDraftWithLineFeed(input);
    expect(line(input.lexical)).toEqual(['其实你现在说的是', '<linebreak>']);
  });

  it('loads a page as it was saved, so opening it writes nothing back', async () => {
    const input = createInput();
    await loadDraftWithLineFeed(input);
    expect(line(input.lexical)).toEqual(['其实你现在说的是\n']);
  });

  it('keeps the line feeds of inline code', () => {
    const { kernel, lexical } = createInput();
    kernel.setDocument('markdown', '`one`');
    update(lexical, () => {
      const text = $getRoot()
        .getAllTextNodes()
        .find((node) => node.getTextContent() === 'one');
      text?.setTextContent('one\ntwo');
    });
    const texts = lexical.getEditorState().read(() =>
      $getRoot()
        .getAllTextNodes()
        .map((node) => node.getTextContent()),
    );
    expect(texts).toContain('one\ntwo');
  });
});
