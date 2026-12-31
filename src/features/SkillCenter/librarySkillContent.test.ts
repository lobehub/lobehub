import { describe, expect, it } from 'vitest';

import { parseSkillMarkdownFrontmatter } from '@/utils/skillMarkdown';

import { flattenSkillFiles, librarySkillMarkdown } from './librarySkillContent';

describe('librarySkillMarkdown', () => {
  it('puts back the front matter the library keeps apart', () => {
    const markdown = librarySkillMarkdown({
      content: '# Deploy\n',
      description: 'Ship: to production',
      name: 'deploy',
    });
    expect(parseSkillMarkdownFrontmatter(markdown)).toEqual({
      body: '# Deploy\n',
      frontmatter: 'name: deploy\ndescription: "Ship: to production"',
    });
  });

  it('keeps front matter that is already there', () => {
    const content = '---\nname: other\n---\n\n# Deploy';
    expect(librarySkillMarkdown({ content, description: null, name: 'deploy' })).toBe(content);
  });
});

describe('flattenSkillFiles', () => {
  it('lists files in folders and stands in for one without text', () => {
    expect(
      flattenSkillFiles(
        [
          {
            children: [{ content: 'ls', name: 'run.sh', path: 'scripts/run.sh', type: 'file' }],
            name: 'scripts',
            path: 'scripts',
            type: 'directory',
          },
          { name: 'logo.png', path: 'logo.png', type: 'file' },
        ],
        'binary',
      ),
    ).toEqual([
      { content: 'ls', path: 'scripts/run.sh' },
      { content: 'binary', path: 'logo.png' },
    ]);
  });
});
