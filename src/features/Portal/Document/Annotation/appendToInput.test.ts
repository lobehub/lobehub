import { parseReferDocumentTags } from '@lobechat/context-engine';
import { CommonPlugin, Kernel, MarkdownPlugin } from '@lobehub/editor';
import { describe, expect, it } from 'vitest';

import { ReferDocumentPlugin } from '@/features/ChatInput/InputEditor/ReferDocument/ReferDocumentPlugin';

import { appendToInput } from './appendToInput';

const createInput = () => {
  const kernel = new Kernel();
  kernel.registerPlugins([CommonPlugin, MarkdownPlugin]);
  kernel.registerPlugin(ReferDocumentPlugin, { decorator: () => null });
  kernel.initNodeEditor();
  const lexical = kernel.getLexicalEditor()!;
  return {
    append: async (text: string) => {
      appendToInput(lexical, text);
      await Promise.resolve();
    },
    markdown: () => String(kernel.getDocument('markdown')).trim(),
    paragraphs: () =>
      (kernel.getDocument('json') as any).root.children.map((paragraph: any) =>
        paragraph.children.map((node: any) =>
          node.type === 'text' ? node.text : `<${node.type} ${node.documentId}>`,
        ),
      ),
  };
};

const MESSAGE =
  '看下我在<refer_document name="行程安排" id="adoc-1" />上的 1 条标注：\n1. 「早市」：为什么';

describe('appendToInput', () => {
  it('shows the document as its chip and fills an empty input from its first line', async () => {
    const input = createInput();
    await input.append(MESSAGE);

    expect(input.paragraphs()).toEqual([
      ['看下我在', '<refer-document adoc-1>', '上的 1 条标注：'],
      ['1. 「早市」：为什么'],
    ]);
  });

  it('sends a reference the server resolves', async () => {
    const input = createInput();
    await input.append(MESSAGE);

    expect(parseReferDocumentTags([{ content: input.markdown(), role: 'user' }])).toMatchObject([
      { documentId: 'adoc-1', title: '行程安排' },
    ]);
  });

  it('keeps what the person already typed, a blank line above', async () => {
    const input = createInput();
    await input.append('先看这个');
    await input.append('1. 「早市」：为什么');

    expect(input.paragraphs()).toEqual([['先看这个'], [], ['1. 「早市」：为什么']]);
  });
});
