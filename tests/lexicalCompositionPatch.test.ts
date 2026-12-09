import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

const lexicalRoot = path.join(process.cwd(), 'node_modules', 'lexical');

const readLexicalBundle = (file: string) => readFileSync(path.join(lexicalRoot, file), 'utf8');

describe('lexical composition cancellation patch', () => {
  it('keeps a repopulated IME text node instead of removing it after an empty composition', () => {
    for (const file of ['Lexical.dev.js', 'Lexical.dev.mjs']) {
      const source = readLexicalBundle(file);

      expect(source).toContain("$setTextContentWithSelection(node, '', selection);");
      expect(source).toContain("node.isAttached() && node.getTextContent() === ''");
    }
  });

  it('applies the same guard to production bundles', () => {
    expect(readLexicalBundle('Lexical.prod.mjs')).toContain(
      'o.isAttached()&&""===o.getTextContent()&&o.remove()',
    );
    expect(readLexicalBundle('Lexical.prod.js')).toContain(
      'i.isAttached()&&""===i.getTextContent()&&i.remove()',
    );
  });
});
