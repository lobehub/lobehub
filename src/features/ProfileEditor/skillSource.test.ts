import { describe, expect, it } from 'vitest';

import { buildSkillSourceMap, resolveUserSkillSource } from './skillSource';

const manifest = { description: 'Demo skill', name: 'demo' };

describe('resolveUserSkillSource', () => {
  it('marks skills with GitHub upstream tracking as github', () => {
    expect(
      resolveUserSkillSource({
        identifier: 'user.gh1',
        manifest,
        source: 'user',
        upstream: { owner: 'lobehub', path: 'skills/guest-post', ref: 'main', repo: 'skills' },
      }),
    ).toBe('github');
  });

  it('marks legacy user skills imported from a GitHub sourceUrl as github', () => {
    expect(
      resolveUserSkillSource({
        identifier: 'user.gh2',
        manifest: {
          ...manifest,
          sourceUrl: 'https://github.com/lobehub/skills/tree/main/guest-post',
        },
        source: 'user',
      }),
    ).toBe('github');
  });

  it('marks hand-created, ZIP-uploaded, or non-GitHub URL skills as custom', () => {
    expect(
      resolveUserSkillSource({
        identifier: 'user.manual',
        manifest,
        source: 'user',
      }),
    ).toBe('custom');

    expect(
      resolveUserSkillSource({
        identifier: 'user.url',
        manifest: { ...manifest, sourceUrl: 'https://example.com/guest-post.zip' },
        source: 'user',
      }),
    ).toBe('custom');
  });
});

describe('buildSkillSourceMap', () => {
  it('maps builtin, community, github, and custom skills to their source keys', () => {
    const map = buildSkillSourceMap({
      builtinSkills: [{ identifier: 'lobe-agent-browser' }],
      marketSkills: [{ identifier: 'market.excalidraw' }],
      userSkills: [
        {
          identifier: 'user.githubSkill',
          manifest,
          source: 'user',
          upstream: { owner: 'lobehub', path: '', ref: 'HEAD', repo: 'guest-post' },
        },
        {
          identifier: 'user.zipSkill',
          manifest,
          source: 'user',
        },
      ],
    });

    expect(Object.fromEntries(map)).toEqual({
      'lobe-agent-browser': 'builtin',
      'market.excalidraw': 'community',
      'user.githubSkill': 'github',
      'user.zipSkill': 'custom',
    });
  });
});
