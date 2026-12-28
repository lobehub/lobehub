import { describe, expect, it } from 'vitest';

import { cleanSkillTitle, extractSkillTitle } from './skillTitle';

describe('extractSkillTitle', () => {
  it('reads the first-level heading below the front matter', () => {
    expect(extractSkillTitle('---\n# a comment\nname: deploy\n---\n\nIntro\n\n# Deploy the app\n')).toBe(
      'Deploy the app',
    );
    expect(extractSkillTitle('# 品牌语气\r\n\r\n## 用词')).toBe('品牌语气');
  });

  it('takes neither a lower heading nor a comment in a code block', () => {
    expect(extractSkillTitle('## Steps\n\n```sh\n# install\nnpm i\n```\n')).toBeUndefined();
    expect(extractSkillTitle('')).toBeUndefined();
  });

  it('drops markdown around the words', () => {
    expect(cleanSkillTitle('**Deploy** `app` with [docs](https://a.b) ##')).toBe(
      'Deploy app with docs',
    );
    expect(cleanSkillTitle(null)).toBeUndefined();
  });
});
