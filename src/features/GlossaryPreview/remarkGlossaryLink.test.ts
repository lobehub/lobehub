import remarkParse from 'remark-parse';
import { unified } from 'unified';
import { describe, expect, it } from 'vitest';

import { remarkGlossaryLink } from './remarkGlossaryLink';
import { extractGlossaryTerms, GLOSSARY_LINK_TAG, splitGlossaryTerms } from './token';

describe('splitGlossaryTerms & extractGlossaryTerms', () => {
  it('parses plain wikilinks and piped display labels', () => {
    expect(splitGlossaryTerms('兼容 [[E2B]] 和 [[OpenSandbox|沙箱]] 协议')).toEqual([
      '兼容 ',
      { term: 'E2B' },
      ' 和 ',
      { display: '沙箱', term: 'OpenSandbox' },
      ' 协议',
    ]);
  });

  it('keeps empty, multiline, or nested brackets untouched', () => {
    expect(splitGlossaryTerms('arr[[0]] and [[]] and [[a\nb]]')).toEqual([
      'arr[[0]] and [[]] and [[a\nb]]',
    ]);
  });

  it('extracts unique terms case-insensitively', () => {
    expect(extractGlossaryTerms('[[OpenSandbox]] vs [[opensandbox]] and [[CRD]]')).toEqual([
      'OpenSandbox',
      'CRD',
    ]);
  });
});

describe('remarkGlossaryLink', () => {
  const parse = (markdown: string) => {
    const processor = unified().use(remarkParse).use(remarkGlossaryLink);
    return processor.runSync(processor.parse(markdown));
  };

  it('turns [[term]] into glossaryTerm nodes while keeping underscores intact', () => {
    const tree = parse('支持 [[post_training]] 和 [[OpenSandbox|云沙箱]]');
    const paragraph = (tree as any).children[0];
    const terms = paragraph.children.filter((n: any) => n.type === 'glossaryTerm');

    expect(terms).toHaveLength(2);
    expect(terms[0].data).toEqual({
      hName: GLOSSARY_LINK_TAG,
      hProperties: { term: 'post_training' },
    });
    expect(terms[1].data).toEqual({
      hName: GLOSSARY_LINK_TAG,
      hProperties: { display: '云沙箱', term: 'OpenSandbox' },
    });
  });

  it('does not transform wikilinks inside inline code, code blocks, or markdown links', () => {
    const tree = parse(
      '`[[InCode]]` and [[[InLink]]](https://example.com)\n\n```\n[[Fenced]]\n```',
    );
    const json = JSON.stringify(tree);
    expect(json).not.toContain('"type":"glossaryTerm"');
  });
});
