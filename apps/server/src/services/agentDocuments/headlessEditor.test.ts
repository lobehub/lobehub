// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { isValidEditorData } from '@/libs/editor/isValidEditorData';

import { AgentDocumentEditRejectedError } from './editRejectedError';
import {
  applyLiteXMLOperations,
  createAgentMarkdownSnapshot,
  createMarkdownEditorSnapshot,
  exportEditorDataSnapshot,
} from './headlessEditor';

const hasNodeType = (value: unknown, type: string): boolean => {
  if (!value || typeof value !== 'object') return false;

  if (!Array.isArray(value) && 'type' in value && value.type === type) return true;

  return Object.values(value).some((child) => {
    if (Array.isArray(child)) {
      return child.some((item) => hasNodeType(item, type));
    }

    return hasNodeType(child, type);
  });
};

const getSpanId = (litexml: string, text: string): string => {
  const match = litexml.match(new RegExp(`<span id="([^"]+)">${text}</span>`));
  expect(match).not.toBeNull();

  return match![1];
};

describe('agent document headless editor', () => {
  it('should create a valid empty snapshot for whitespace-only markdown', async () => {
    const snapshot = await createMarkdownEditorSnapshot(' \n ');

    expect(snapshot.content).toBe('');
    expect(isValidEditorData(snapshot.editorData)).toBe(true);
  });

  it('should keep inline dollar text as plain text while preserving block math', async () => {
    const snapshot = await createMarkdownEditorSnapshot(
      'Budget variable: $x$ and $100k\n\n$$\nE = mc^2\n$$',
    );

    expect(snapshot.content).toContain('Budget variable: $x$ and $100k');
    expect(hasNodeType(snapshot.editorData, 'math')).toBe(false);
    expect(hasNodeType(snapshot.editorData, 'mathBlock')).toBe(true);
  });

  it('should round-trip a heading list item between Markdown and editor data', async () => {
    const markdown = '1. ## Overview\n2. Details\n';

    const fromMarkdown = await createMarkdownEditorSnapshot(markdown);
    const [overview, details] = (fromMarkdown.editorData as any).root.children[0].children;

    expect(overview.$.listHeading).toBe('h2');
    expect(details.$.listHeading).toBeUndefined();
    expect(hasNodeType(fromMarkdown.editorData, 'heading')).toBe(false);

    const fromEditorData = await exportEditorDataSnapshot({ editorData: fromMarkdown.editorData });

    expect(fromEditorData.content).toBe(markdown);
  });

  it('should safely serialize concurrent headless document lifecycles', async () => {
    const sources = await Promise.all(
      Array.from({ length: 6 }, (_, index) =>
        createMarkdownEditorSnapshot(
          `# Report ${index}\n\n| Supplier | Price |\n| --- | --- |\n${`| Vendor ${index} | $${index} |\n`.repeat(40)}`,
        ),
      ),
    );

    const snapshots = await Promise.all(
      sources.map((source) =>
        exportEditorDataSnapshot({
          editorData: source.editorData,
          fallbackContent: source.content,
          litexml: true,
        }),
      ),
    );

    snapshots.forEach((snapshot, index) => {
      expect(snapshot.content).toContain(`Report ${index}`);
      expect(snapshot.litexml).toContain(`Vendor ${index}`);
    });
  });

  it('should keep a review diff for a replaced top-level block', async () => {
    const initial = await exportEditorDataSnapshot({
      fallbackContent: 'Original',
      litexml: true,
    });
    const blockId = initial.litexml!.match(/<p id="(\w+)">/)![1];

    const snapshot = await applyLiteXMLOperations({
      editorData: initial.editorData,
      fallbackContent: initial.content,
      operations: [
        {
          action: 'modify',
          litexml: `<p id="${blockId}"><span>Updated</span></p>`,
        },
      ],
    });

    // Markdown and LiteXML exports are auto-normalized by the headless editor,
    // so they show the accepted view — this is what Context Engine injects and
    // what LLMs see when reading the document.
    expect(snapshot.content).toBe('Updated\n');
    expect(snapshot.litexml).toContain('Updated');

    // editorData (the persisted form) retains the diff node so the page editor
    // can render a review UI when the user next opens the document.
    expect(hasNodeType(snapshot.editorData, 'diff')).toBe(true);
  });

  it('should apply an inline edit directly so the block keeps its id', async () => {
    const initial = await exportEditorDataSnapshot({
      fallbackContent: 'Original',
      litexml: true,
    });
    const blockId = initial.litexml!.match(/<p id="(\w+)">/)![1];
    const textId = getSpanId(initial.litexml!, 'Original');

    const snapshot = await applyLiteXMLOperations({
      editorData: initial.editorData,
      fallbackContent: initial.content,
      operations: [{ action: 'modify', litexml: `<span id="${textId}">Updated</span>` }],
    });

    expect(snapshot.content).toBe('Updated\n');
    expect(snapshot.litexml).toContain(`<p id="${blockId}">`);
    expect(hasNodeType(snapshot.editorData, 'diff')).toBe(false);
  });

  it('should fall back to Markdown when valid editor data hydrates to an empty document', async () => {
    const empty = await createMarkdownEditorSnapshot('');

    const snapshot = await exportEditorDataSnapshot({
      editorData: empty.editorData,
      fallbackContent: 'Fallback content',
      litexml: true,
    });

    expect(snapshot.content).toBe('Fallback content\n');
    expect(snapshot.litexml).toContain('Fallback content');
    expect(snapshot.recoveredFromMarkdown).toBe(true);

    const textId = getSpanId(snapshot.litexml!, 'Fallback content');
    const modified = await applyLiteXMLOperations({
      editorData: snapshot.editorData,
      fallbackContent: snapshot.content,
      operations: [
        {
          action: 'modify',
          litexml: `<span id="${textId}">Updated after recovery</span>`,
        },
      ],
    });

    expect(modified.content).toBe('Updated after recovery\n');
  });

  it('should insert a LiteXML fragment with multiple top-level nodes', async () => {
    const initial = await exportEditorDataSnapshot({
      fallbackContent: 'Original',
      litexml: true,
    });
    const textId = getSpanId(initial.litexml!, 'Original');

    const snapshot = await applyLiteXMLOperations({
      editorData: initial.editorData,
      fallbackContent: initial.content,
      operations: [
        {
          action: 'insert',
          afterId: textId,
          litexml: '<h2>Evidence</h2><p>Verified</p>',
        },
      ],
    });

    expect(snapshot.content).toContain('## Evidence');
    expect(snapshot.content).toContain('Verified');
  });

  it('should reject a node edit that unexpectedly clears a non-empty document', async () => {
    const initial = await exportEditorDataSnapshot({
      fallbackContent: 'Original',
      litexml: true,
    });
    const textId = getSpanId(initial.litexml!, 'Original');

    await expect(
      applyLiteXMLOperations({
        editorData: initial.editorData,
        fallbackContent: initial.content,
        operations: [{ action: 'remove', id: textId }],
      }),
    ).rejects.toThrow('unexpectedly produced empty content');
  });

  it('should reject a node edit that targets an unknown node id', async () => {
    const initial = await exportEditorDataSnapshot({
      fallbackContent: 'Original',
      litexml: true,
    });

    await expect(
      applyLiteXMLOperations({
        editorData: initial.editorData,
        fallbackContent: initial.content,
        operations: [
          {
            action: 'insert',
            afterId: 'missing-node',
            litexml: '<p>New content</p>',
          },
        ],
      }),
    ).rejects.toThrow('Operation 1 of 1 (insert) failed: node "missing-node" not found');
  });

  it("should mark a rejected node edit as the caller's error", async () => {
    const initial = await exportEditorDataSnapshot({
      fallbackContent: 'Original',
      litexml: true,
    });

    await expect(
      applyLiteXMLOperations({
        editorData: initial.editorData,
        fallbackContent: initial.content,
        operations: [{ action: 'remove', id: 'missing-node' }],
      }),
    ).rejects.toBeInstanceOf(AgentDocumentEditRejectedError);
  });

  // #17879: a long single-node write was reported as saved while the stored
  // text was cut at ~1350 characters. The full text must round-trip, and a
  // payload cut off before its closing tag must be rejected, not half-saved.
  describe('a long single-node modify', () => {
    const spanOf = async () => {
      const initial = await exportEditorDataSnapshot({
        fallbackContent: 'old text',
        litexml: true,
      });
      const spanId = initial.litexml!.match(/<span id="([^"]+)">old text<\/span>/)![1];
      return { initial, spanId };
    };

    it('saves 5000 characters intact', async () => {
      const { initial, spanId } = await spanOf();
      const text = '测'.repeat(5000);

      const result = await applyLiteXMLOperations({
        editorData: initial.editorData,
        operations: [{ action: 'modify', litexml: `<span id="${spanId}">${text}</span>` }],
      });

      expect(result.content.trim()).toBe(text);
    });

    it('rejects a payload cut off before its closing tag', async () => {
      const { initial, spanId } = await spanOf();

      await expect(
        applyLiteXMLOperations({
          editorData: initial.editorData,
          operations: [{ action: 'modify', litexml: `<span id="${spanId}">${'测'.repeat(1500)}` }],
        }),
      ).rejects.toThrow('<span> is never closed');
    });
  });

  describe('LiteXML that is not well-formed', () => {
    // Fragment from a real modifyNodes insert that was reported as
    // "the editor rejected it": the text holds a raw `<model>`.
    const fragment =
      '<h2>404 真因</h2><ol><li>填成 https://api.deepseek.com/v1，请求打到 /v1/messages。</li><li>lh provider test -m <model> 能把“模型 ID 是否有效”变成回执。</li></ol>';

    const lastParagraphId = async () => {
      const initial = await exportEditorDataSnapshot({
        fallbackContent: 'first\n\nlast',
        litexml: true,
      });
      const ids = [...initial.litexml!.matchAll(/<p id="([^"]+)"/g)].map((match) => match[1]);

      return { afterId: ids.at(-1)!, initial };
    };

    it('reads a raw "<" that starts no tag of the editor as text', async () => {
      const { afterId, initial } = await lastParagraphId();

      const result = await applyLiteXMLOperations({
        editorData: initial.editorData,
        operations: [
          { action: 'insert', afterId, litexml: fragment },
          {
            action: 'insert',
            afterId,
            litexml:
              '<p>level <DEBUG> of Map<string, number>, if (a<b)</p><p>one<br>two</p><p>填 <中文></p>',
          },
          { action: 'modify', litexml: [`<p id="${afterId}">last <T></p>`] },
        ],
      });

      // Markdown may escape the "<" itself; both read the same.
      const text = result.content.replaceAll('\\<', '<');
      expect(text).toContain('test -m <model> 能把');
      expect(text).toContain('level <DEBUG> of Map<string, number>, if (a<b)');
      expect(text).toContain('one\ntwo');
      expect(text).toContain('填 <中文>');
      expect(text).toContain('last <T>');
    });

    it('names the unclosed tag and how to escape it when it cannot tell text from markup', async () => {
      const { afterId, initial } = await lastParagraphId();

      const attempt = applyLiteXMLOperations({
        editorData: initial.editorData,
        operations: [{ action: 'insert', afterId, litexml: '<p>wrap it in a <span> first</p>' }],
      });

      await expect(attempt).rejects.toThrow(
        'Operation 1 of 1 (insert) failed: litexml is not well-formed XML (<span> is never closed)',
      );
      await expect(attempt).rejects.toThrow('"&lt;"');
      await expect(attempt).rejects.not.toThrow('the editor rejected it');
    });

    it('applies the same fragment once the text escapes "<", bare URL included', async () => {
      const { afterId, initial } = await lastParagraphId();

      const result = await applyLiteXMLOperations({
        editorData: initial.editorData,
        operations: [
          { action: 'insert', afterId, litexml: fragment.replace('<model>', '&lt;model&gt;') },
        ],
      });

      expect(result.content).toContain('https://api.deepseek.com/v1');
      expect(result.content).toContain('<model>');
    });
  });

  describe('text given where a node id belongs', () => {
    const load = () =>
      exportEditorDataSnapshot({
        fallbackContent: 'intro\n\n12/21 shipped the fix\n\n- same\n- same\n\ntail',
        litexml: true,
      });

    it('inserts next to the only block with that text', async () => {
      const initial = await load();

      const result = await applyLiteXMLOperations({
        editorData: initial.editorData,
        operations: [
          { action: 'insert', afterId: '12/21 shipped', litexml: '<p>12/22 verified</p>' },
          { action: 'insert', beforeId: '## intro', litexml: '<p>top</p>' },
        ],
      });

      expect(result.content).toMatch(
        /^top\n\nintro\n\n12\/21 shipped the fix\n\n12\/22 verified\n\n/,
      );
    });

    it('preserves batch order when mixing a quote anchor and canonical id for the same block', async () => {
      const initial = await load();
      const id = initial.litexml!.match(/<p id="(\w+)">\s*<span id="\w+">12\/21/)![1];

      const mixed = await applyLiteXMLOperations({
        editorData: initial.editorData,
        operations: [
          { action: 'insert', afterId: '12/21 shipped the fix', litexml: '<p>First</p>' },
          { action: 'insert', afterId: id, litexml: '<p>Second</p>' },
        ],
      });

      expect(mixed.content).toContain('12/21 shipped the fix\n\nFirst\n\nSecond');

      const twoQuotes = await applyLiteXMLOperations({
        editorData: initial.editorData,
        operations: [
          { action: 'insert', afterId: '12/21 shipped the fix', litexml: '<p>First</p>' },
          { action: 'insert', afterId: '12/21 shipped', litexml: '<p>Second</p>' },
        ],
      });

      expect(twoQuotes.content).toContain('12/21 shipped the fix\n\nFirst\n\nSecond');
    });

    it('stops merging quoted after-inserts when an operation in between removes that anchor', async () => {
      const initial = await load();
      const id = initial.litexml!.match(/<p id="(\w+)">\s*<span id="\w+">12\/21/)![1];

      await expect(
        applyLiteXMLOperations({
          editorData: initial.editorData,
          operations: [
            { action: 'insert', afterId: '12/21 shipped the fix', litexml: '<p>First</p>' },
            { action: 'remove', id },
            { action: 'insert', afterId: '12/21 shipped the fix', litexml: '<p>Second</p>' },
          ],
        }),
      ).rejects.toThrow(`node "${id}" not found in the document`);
    });

    it('never guesses between blocks, nor what to change or remove, but names the ids', async () => {
      const initial = await load();
      const id = initial.litexml!.match(/<p id="(\w+)">\s*<span id="\w+">12\/21/)![1];
      const apply = (operation: any) =>
        applyLiteXMLOperations({ editorData: initial.editorData, operations: [operation] });

      await expect(
        apply({ action: 'insert', afterId: 'same', litexml: '<li>x</li>' }),
      ).rejects.toThrow(/"same" is text, not an id; it is in <li id="\w+">, <li id="\w+">/);
      for (const operation of [
        { action: 'remove', id: '12/21 shipped the fix' },
        { action: 'modify', litexml: '<p id="12/21 shipped the fix">x</p>' },
      ])
        await expect(apply(operation)).rejects.toThrow(
          `"12/21 shipped the fix" is text, not an id; it is in <p id="${id}">`,
        );
      await expect(apply({ action: 'remove', id: 'zzzzzzzz' })).rejects.toThrow(
        'Call readDocument to get the current node ids',
      );
    });
  });

  describe('raw JSON content', () => {
    // Shape of a real createDocument body: a JSON lorebook whose strings hold
    // escaped quotes, `\n` and a `__` placeholder.
    const json = JSON.stringify(
      {
        entries: [
          {
            content: '维护"谁知道什么"的全表。\n压缩办法：压成"背景事件：__（影响已消化）"一行。',
            key: ['曝光', '知道'],
          },
          { content: '其余在校人员：__（不知情）', key: [] },
        ],
      },
      null,
      2,
    );

    it('rejects raw JSON with a way to store it verbatim instead of rewriting it', async () => {
      // Markdown alone drops the escapes and pairs the placeholders into bold.
      const markdown = await createMarkdownEditorSnapshot(json);
      expect(() => JSON.parse(markdown.content)).toThrow();

      await expect(createAgentMarkdownSnapshot(json)).rejects.toThrow(
        /raw JSON.*Nothing was saved\. Wrap the JSON in a fenced code block/,
      );
    });

    it('stores the same JSON byte-exact inside a json code fence', async () => {
      const fenced = `\`\`\`json\n${json}\n\`\`\``;
      const snapshot = await createAgentMarkdownSnapshot(fenced);
      const body = snapshot.content.match(/```json\n([\S\s]*?)\n```/)?.[1];

      expect(body).toBe(json);
      expect((await createAgentMarkdownSnapshot(snapshot.content)).content).toBe(snapshot.content);
    });

    it('keeps accepting Markdown that only starts like JSON', async () => {
      await expect(
        createAgentMarkdownSnapshot('[link](https://example.com) text'),
      ).resolves.toBeDefined();
      await expect(createAgentMarkdownSnapshot('{draft} notes')).resolves.toBeDefined();
    });
  });

  // T-775: crawl captures (raw HTML/XML pages that Markdown parsing empties)
  // used to persist as empty-parse shells via the unguarded snapshot: content=''
  // + editorData {root:{children:[]}}. The shell then read back as Lexical error
  // #38 ("the editor state is empty"), blocked copy/remove cleanup, and cloned
  // itself through copyDocument. The guarded agent snapshot must reject those
  // bodies instead of minting another shell.
  describe('empty-parse bodies (crawl captures)', () => {
    const htmlBody =
      '<!DOCTYPE html><html><head><title>Page</title></head><body>' +
      '<div class="row"><span>cell</span></div>'.repeat(500) +
      '</body></html>';

    const xmlBody =
      '<?xml version="1.0" encoding="UTF-8"?>\n<results>' +
      Array.from(
        { length: 200 },
        (_, i) =>
          `<result><title>T${i}</title><content>Body text ${i} with some length to it.</content><url>https://example.com/${i}</url></result>`,
      ).join('') +
      '</results>';

    it('rejects a raw HTML crawl body that parses to nothing', async () => {
      // Unguarded snapshot silently mints the shell:
      const unguarded = await createMarkdownEditorSnapshot(htmlBody);
      expect(unguarded.content).toBe('');
      expect(isValidEditorData(unguarded.editorData)).toBe(false);

      await expect(createAgentMarkdownSnapshot(htmlBody)).rejects.toThrow(
        /empty document after Markdown parsing/i,
      );
    });

    it('rejects a raw XML crawl body that parses to nothing', async () => {
      const unguarded = await createMarkdownEditorSnapshot(xmlBody);
      expect(unguarded.content).toBe('');

      // `<?xml …` hits the LiteXML guard before the empty-parse guard; either
      // way the body is rejected and nothing is persisted.
      await expect(createAgentMarkdownSnapshot(xmlBody)).rejects.toThrow(
        /looks like LiteXML|empty document after Markdown parsing/i,
      );
    });

    it('rejects an XML document fragment body that parses to nothing', async () => {
      // A comment-only XML fragment carries no Markdown-renderable text — the
      // empty-parse guard's case.
      const fragment =
        '<results>' +
        Array.from({ length: 200 }, (_, i) => `<!-- result row ${i} -->`).join('') +
        '</results>';

      const unguarded = await createMarkdownEditorSnapshot(fragment);
      expect(unguarded.content).toBe('');

      await expect(createAgentMarkdownSnapshot(fragment)).rejects.toThrow(
        /empty document after Markdown parsing/i,
      );
    });

    it('still accepts real Markdown bodies of any length', async () => {
      const markdown = Array.from(
        { length: 300 },
        (_, i) => `## Section ${i}\n\nParagraph ${i} with content.\n`,
      ).join('\n');

      const snapshot = await createAgentMarkdownSnapshot(markdown);
      expect(snapshot.content).toContain('Section 0');
      expect(isValidEditorData(snapshot.editorData)).toBe(true);
    });
  });
});
