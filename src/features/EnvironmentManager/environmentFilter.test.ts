import { describe, expect, it } from 'vitest';

import { filterEnvironments, type SearchableEnvironment } from './environmentFilter';

const envs: (SearchableEnvironment & { id: string })[] = [
  {
    configuration: {
      sources: [{ kind: 'git', url: 'https://github.com/lobehub/lobehub.git' }],
    },
    creator: { avatar: null, fullName: 'Ada Lovelace', id: 'u1', username: 'ada' },
    description: 'Main monorepo workspace',
    id: 'env-1',
    name: 'LobeHub Dev',
  },
  {
    configuration: undefined,
    creator: { avatar: null, fullName: 'Grace Hopper', id: 'u2', username: 'grace' },
    description: null,
    id: 'env-2',
    name: 'TTS Sandbox',
    repository: 'lobehub/lobe-tts',
  },
  {
    configuration: {
      sources: [
        { kind: 'git', url: 'https://github.com/lobehub-biz/agent-mail.git' },
        { kind: 'git', url: 'https://github.com/lobehub/lobe-editor' },
      ],
    },
    creator: null,
    description: '中文测试环境',
    id: 'env-3',
    name: 'Multi Repo',
  },
];

describe('filterEnvironments', () => {
  it('returns all environments when keyword is empty or whitespace', () => {
    expect(filterEnvironments(envs)).toHaveLength(3);
    expect(filterEnvironments(envs, '   ')).toHaveLength(3);
  });

  it('matches name, description, repositories and creator case-insensitively', () => {
    expect(filterEnvironments(envs, 'lobehub dev').map((e) => e.id)).toEqual(['env-1']);
    expect(filterEnvironments(envs, 'MONOREPO').map((e) => e.id)).toEqual(['env-1']);
    expect(filterEnvironments(envs, 'lobe-tts').map((e) => e.id)).toEqual(['env-2']);
    expect(filterEnvironments(envs, 'lobe-editor').map((e) => e.id)).toEqual(['env-3']);
    expect(filterEnvironments(envs, '中文测试').map((e) => e.id)).toEqual(['env-3']);
    expect(filterEnvironments(envs, 'hopper').map((e) => e.id)).toEqual(['env-2']);
    expect(filterEnvironments(envs, 'ada').map((e) => e.id)).toEqual(['env-1']);
  });

  it('returns an empty list when nothing matches', () => {
    expect(filterEnvironments(envs, 'non-existent-keyword')).toEqual([]);
  });
});
