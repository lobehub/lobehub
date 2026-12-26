import { describe, expect, it } from 'vitest';

import { createInputTemplateDocument, parseInputTemplate, storeInputSlots } from './syntax';

describe('parseInputTemplate', () => {
  it('splits text and slots in order', () => {
    expect(parseInputTemplate('帮我审一下 [[仓库地址或本地路径]] 的源码，重点看 [[模块]]')).toEqual(
      [
        { text: '帮我审一下 ', type: 'text' },
        { hint: '仓库地址或本地路径', type: 'slot' },
        { text: ' 的源码，重点看 ', type: 'text' },
        { hint: '模块', type: 'slot' },
      ],
    );
  });

  it('trims the hint', () => {
    expect(parseInputTemplate('[[ domain ]]')).toEqual([{ hint: 'domain', type: 'slot' }]);
  });

  it.each(['no slot', '[single]', '[[]]', '[[  ]]', '[[unclosed', '[[a\nb]]', ''])(
    'keeps %j as text',
    (template) => {
      expect(parseInputTemplate(template)).toEqual(
        template ? [{ text: template, type: 'text' }] : [],
      );
    },
  );
});

describe('createInputTemplateDocument', () => {
  it('returns nothing for a template without slots', () => {
    expect(createInputTemplateDocument('先帮我在本地起一个靶场')).toBeUndefined();
  });

  it('keeps one paragraph per line', () => {
    const document = createInputTemplateDocument('first\n\n[[domain]]');
    expect(document?.root.children.map((paragraph) => paragraph.children.length)).toEqual([
      1, 0, 1,
    ]);
  });
});

describe('storeInputSlots', () => {
  it('returns the same document when it has no slots', () => {
    const document = createInputTemplateDocument('[[domain]]');
    expect(storeInputSlots(document)).toBe(document);
    expect(storeInputSlots(undefined)).toBeUndefined();
  });
});
