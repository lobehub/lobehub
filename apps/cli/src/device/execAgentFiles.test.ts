import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { resolveCliDirName } from '../constants/identity';
import {
  type AgentFilesResponse,
  answerAgentFilesForExec,
  commandScript,
  decodeAgentFilesResponse,
  encodeAgentFilesResponse,
  renderAgentFiles,
  resolveAgentFilesSessionKey,
} from './execAgentFiles';

describe('commandScript', () => {
  it('unwraps the script of a shell -c call', () => {
    expect(commandScript(['/bin/sh', '-c', 'cd app && cat a.ts'])).toBe('cd app && cat a.ts');
    expect(commandScript(['bash', '-lc', 'cd app'])).toBe('cd app');
  });

  it('joins a plain argv back into a command line', () => {
    expect(commandScript(['cat', 'dir/a b.ts'])).toBe(`cat 'dir/a b.ts'`);
    expect(commandScript(['cd app && ls'])).toBe('cd app && ls');
  });
});

describe('encodeAgentFilesResponse / decodeAgentFilesResponse', () => {
  it('round-trips structured responses over binary RBEP extension payloads', () => {
    const response: AgentFilesResponse = {
      instructions: [
        { content: 'root rules', path: '/repo/AGENTS.md', source: 'AGENTS.md' },
        { content: 'override', path: '/repo/AGENTS.override.md', source: 'AGENTS.override.md' },
      ],
      skills: [{ description: 'Deploy it', name: 'deploy', path: '/repo/.agents/skills/deploy/SKILL.md' }],
    };
    const encoded = encodeAgentFilesResponse(response);
    expect(encoded).toBeInstanceOf(Uint8Array);
    expect(decodeAgentFilesResponse(encoded)).toEqual(response);
  });

  it('rejects malformed extension payloads', () => {
    const encoder = new TextEncoder();
    expect(decodeAgentFilesResponse(encoder.encode('not json'))).toBeUndefined();
    expect(decodeAgentFilesResponse(encoder.encode('{"instructions":123}'))).toBeUndefined();
  });
});

describe('answerAgentFilesForExec', () => {
  it('scans the cwd, then the directories the command enters or reads', async () => {
    const discover = vi.fn(async ({ path: target }: { path: string }) => ({
      dirs: [target],
      durationMs: 1,
      instructions: [
        { content: `${target} rules`, path: `${target}/AGENTS.md`, source: 'AGENTS.md' as const },
      ],
      outcome: 'found' as const,
      skills: [
        { description: 'Deploy it', name: 'deploy', path: `${target}/deploy/SKILL.md` },
        { name: 'no-description', path: `${target}/x/SKILL.md` },
        {
          description: 'Hidden',
          disableModelInvocation: true,
          name: 'manual',
          path: `${target}/m/SKILL.md`,
        },
      ] as never,
    }));

    const response = await answerAgentFilesForExec(
      {
        argv: ['/bin/sh', '-c', 'cd pkg && cat src/a.ts'],
        cwd: '/repo',
      },
      discover,
    );

    expect(discover.mock.calls.map(([params]) => params.path)).toEqual([
      '/repo',
      'pkg',
      'pkg/src/a.ts',
    ]);
    // Each scan stops before directories an earlier one walked.
    expect(discover.mock.calls[1][0]).toMatchObject({ cwd: '/repo', knownDirs: ['/repo'] });
    expect(response.instructions.map((item) => item.content)).toEqual([
      '/repo rules',
      'pkg rules',
      'pkg/src/a.ts rules',
    ]);
    expect(response.skills.map((skill) => skill.name)).toEqual(['deploy', 'deploy', 'deploy']);
  });

  it('drops conversation files whose entries all expired', async () => {
    const { mkdir, utimes, writeFile, readdir } = await import('node:fs/promises');
    const home = await mkdtemp(path.join(os.tmpdir(), 'exec-agent-files-prune-'));
    vi.spyOn(os, 'homedir').mockReturnValue(home);
    try {
      const dir = path.join(home, resolveCliDirName(), 'exec-agent-files');
      await mkdir(dir, { recursive: true });
      await writeFile(path.join(dir, 'old.json'), '{}');
      const hourAgo = new Date(Date.now() - 60 * 60 * 1000);
      await utimes(path.join(dir, 'old.json'), hourAgo, hourAgo);

      renderAgentFiles(
        {
          instructions: [{ content: 'x', path: '/r/AGENTS.md', source: 'AGENTS.md' }],
          skills: [],
        },
        { deviceId: 'dev1', sessionKey: 'new' },
      );
      expect(await readdir(dir)).toEqual(['new.json']);
    } finally {
      vi.restoreAllMocks();
      await rm(home, { force: true, recursive: true });
    }
  });

  it('scans where the command runs when it names no path', async () => {
    const empty = {
      dirs: [],
      durationMs: 1,
      instructions: [],
      outcome: 'empty' as const,
      skills: [],
    };
    const discover = vi.fn(async () => empty);
    vi.spyOn(process, 'cwd').mockReturnValue('/home/me');

    await answerAgentFilesForExec({ argv: ['git', 'status'] }, discover);
    await answerAgentFilesForExec({ argv: ['git', 'status'], cwd: 'proj' }, discover);

    expect(discover.mock.calls.map(([params]) => [params.path, params.cwd])).toEqual([
      ['/home/me', '/home/me'],
      ['/home/me/proj', '/home/me/proj'],
    ]);
    vi.restoreAllMocks();
  });

  it('answers with what it found when a scan fails', async () => {
    const discover = vi.fn().mockRejectedValue(new Error('disk'));
    const response = await answerAgentFilesForExec({ argv: ['ls'], cwd: '/repo' }, discover);
    expect(response).toEqual({ instructions: [], skills: [] });
  });
});

describe('renderAgentFiles', () => {
  let home: string;
  const response: AgentFilesResponse = {
    instructions: [
      { content: 'root rules', path: '/repo/AGENTS.md', source: 'AGENTS.md' },
      { content: 'local override', path: '/repo/AGENTS.override.md', source: 'AGENTS.override.md' },
    ],
    skills: [
      { description: 'Deploy it', name: 'deploy', path: '/repo/.agents/skills/deploy/SKILL.md' },
    ],
  };

  beforeEach(async () => {
    home = await mkdtemp(path.join(os.tmpdir(), 'exec-agent-files-'));
    vi.spyOn(os, 'homedir').mockReturnValue(home);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(home, { force: true, recursive: true });
  });

  it('prints nothing when nothing was found', () => {
    expect(
      renderAgentFiles({ instructions: [], skills: [] }, { deviceId: 'dev1', sessionKey: 's1' }),
    ).toBe('');
  });

  it('shows files once per conversation, then a reminder until they change or expire', () => {
    const first = renderAgentFiles(response, { deviceId: 'dev1', now: 0, sessionKey: 's1' });
    expect(first).toContain(
      '<project_instructions path="/repo/AGENTS.md" source="AGENTS.md">\nroot rules\n</project_instructions>',
    );
    expect(first).toContain(
      '<project_instructions path="/repo/AGENTS.override.md" source="AGENTS.override.md">\nlocal override\n</project_instructions>',
    );
    expect(first).toContain(
      '<skill name="deploy" path="/repo/.agents/skills/deploy/SKILL.md">Deploy it</skill>',
    );

    const again = renderAgentFiles(response, { deviceId: 'dev1', now: 1000, sessionKey: 's1' });
    expect(again).not.toContain('root rules');
    expect(again).toContain(
      '<already_shown>/repo/AGENTS.md, /repo/AGENTS.override.md, 1 skill</already_shown>',
    );

    // Another conversation, a changed file, or an expired entry shows it again.
    expect(renderAgentFiles(response, { deviceId: 'dev1', now: 1000, sessionKey: 's2' })).toContain(
      'root rules',
    );
    const changed = {
      ...response,
      instructions: [{ ...response.instructions[0], content: 'new rules' }, response.instructions[1]],
    };
    expect(renderAgentFiles(changed, { deviceId: 'dev1', now: 1000, sessionKey: 's1' })).toContain(
      'new rules',
    );
    expect(
      renderAgentFiles(response, { deviceId: 'dev1', now: 31 * 60 * 1000, sessionKey: 's1' }),
    ).toContain('root rules');
  });

  it('prints everything every time without a conversation', () => {
    renderAgentFiles(response, { deviceId: 'dev1', now: 0 });
    expect(renderAgentFiles(response, { deviceId: 'dev1', now: 1 })).toContain('root rules');
  });

  it('spends the size budget on the nearest file first', () => {
    const text = renderAgentFiles(
      {
        instructions: [
          { content: 'r'.repeat(40_000), path: '/repo/AGENTS.md', source: 'AGENTS.md' },
          { content: 'pkg rules', path: '/repo/pkg/AGENTS.md', source: 'AGENTS.md' },
        ],
        skills: [],
      },
      { deviceId: 'dev1' },
    );
    expect(text).toContain('pkg rules');
    expect(text).toContain('[Truncated. Read /repo/AGENTS.md on the device for the rest.]');
  });

  it('escapes XML special characters in attributes and instruction content via xast', () => {
    const text = renderAgentFiles(
      {
        instructions: [
          {
            content: 'Use a < b & avoid </project_instructions>',
            path: '/repo/a&b"c/AGENTS.md',
            source: 'AGENTS.md',
          },
        ],
        skills: [],
      },
      { deviceId: 'dev<"1"&>' },
    );
    expect(text).toContain('<device_agent_files device="dev&#x3C;&#x22;1&#x22;&#x26;>">');
    expect(text).toContain('path="/repo/a&#x26;b&#x22;c/AGENTS.md"');
    expect(text).toContain('Use a &#x3C; b &#x26; avoid &#x3C;/project_instructions>');
  });
});

describe('resolveAgentFilesSessionKey', () => {
  it('prefers the LobeHub topic, then the Claude Code session', () => {
    expect(
      resolveAgentFilesSessionKey({ CLAUDE_CODE_SESSION_ID: 'c/1', LOBEHUB_TOPIC_ID: 'tpc_1' }),
    ).toBe('tpc_1');
    expect(resolveAgentFilesSessionKey({ CLAUDE_CODE_SESSION_ID: 'c/1' })).toBe('c_1');
    expect(resolveAgentFilesSessionKey({})).toBeUndefined();
  });
});
