import { describe, expect, it } from 'vitest';

import { applyPersonaEdits, labelPersona, splitPersona } from '../personaSections';

const persona = [
  '# 小林',
  '',
  '一句开场。',
  '',
  '## 身份',
  '',
  '你在做设计。',
  '',
  '### 细节',
  '保留。',
  '',
  '## 当前重点',
  '',
  '你在准备展览。',
  '',
].join('\n');

describe('persona sections', () => {
  it('gives the text back when the pieces are joined, headings or not', () => {
    for (const text of [persona, 'no headings at all\n', '# A\n1\n# B\n2'])
      expect(splitPersona(text).join('')).toBe(text);
    expect(splitPersona(persona)).toHaveLength(3);
    expect(splitPersona('# A\n1\n# B\n2')).toHaveLength(2);
    expect(labelPersona(persona)).toContain('[S3]\n## 当前重点');
  });

  it('changes only the section an edit names', () => {
    const next = applyPersonaEdits(persona, [
      { content: '## 当前重点\n展览已经开幕。', heading: '当前重点', target: 'S3' },
    ]);
    expect(next).toBe(persona.replace('你在准备展览。', '展览已经开幕。').trim());
  });

  it('takes a new section with an existing name as an update of that section', () => {
    expect(
      applyPersonaEdits(persona, [{ content: '展览已经开幕。', heading: '当前重点', target: '' }]),
    ).toBe(persona.replace('你在准备展览。', '展览已经开幕。').trim());
  });

  it('adds, renames and removes sections', () => {
    const next = applyPersonaEdits(persona, [
      { content: '', heading: '', target: 'S2' },
      { content: '展览结束了。', heading: '近期进展', target: 'S3' },
      { content: '你喜欢直接的回答。', heading: '沟通', target: '' },
      { content: '', heading: '空的', target: 'S9' },
    ]);
    expect(next).toBe(
      '# 小林\n\n一句开场。\n\n## 近期进展\n\n展览结束了。\n\n## 沟通\n\n你喜欢直接的回答。',
    );
  });

  it('builds a first persona from new sections', () => {
    expect(applyPersonaEdits('', [{ content: 'a', heading: '身份', target: '' }])).toBe(
      '## 身份\n\na',
    );
  });
});
