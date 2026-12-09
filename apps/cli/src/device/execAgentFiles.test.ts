import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { resolveCliDirName } from '../constants/identity';
import {
  type AgentFilesResponse,
  answerAgentFilesRequest,
  commandScript,
  parseAgentFilesRequest,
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

describe('parseAgentFilesRequest', () => {
  it('rejects anything but a request', () => {
    expect(parseAgentFilesRequest('not json')).toBeUndefined();
    expect(parseAgentFilesRequest('{"type":"other","argv":[]}')).toBeUndefined();
    expect(
      parseAgentFilesRequest('{"type":"agent_files_request","argv":["ls"],"cwd":"/r"}'),
    ).toEqual({ argv: ['ls'], cwd: '/r', type: 'agent_files_request' });
  });
});

describe('answerAgentFilesRequest', () => {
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

    const response = await answerAgentFilesRequest(
      {
        argv: ['/bin/sh', '-c', 'cd pkg && cat src/a.ts'],
        cwd: '/repo',
        type: 'agent_files_request',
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
          type: 'agent_files_response',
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
      outcome: 'not_found' as const,
      skills: [],
    };
    const discover = vi.fn(async () => empty);
    vi.spyOn(process, 'cwd').mockReturnValue('/home/me');

    await answerAgentFilesRequest(
      { argv: ['git', 'status'], type: 'agent_files_request' },
      discover,
    );
    await answerAgentFilesRequest(
      { argv: ['git', 'status'], cwd: 'proj', type: 'agent_files_request' },
      discover,
    );

    expect(discover.mock.calls.map(([params]) => [params.path, params.cwd])).toEqual([
      ['/home/me', '/home/me'],
      ['/home/me/proj', '/home/me/proj'],
    ]);
    vi.restoreAllMocks();
  });

  it('answers with what it found when a scan fails', async () => {
    const discover = vi.fn().mockRejectedValue(new Error('disk'));
    const response = await answerAgentFilesRequest(
      { argv: ['ls'], cwd: '/repo', type: 'agent_files_request' },
      discover,
    );
    expect(response).toEqual({ instructions: [], skills: [], type: 'agent_files_response' });
  });
});

describe('renderAgentFiles', () => {
  let home: string;
  const response: AgentFilesResponse = {
    instructions: [{ content: 'root rules', path: '/repo/AGENTS.md', source: 'AGENTS.md' }],
    skills: [
      { description: 'Deploy it', name: 'deploy', path: '/repo/.agents/skills/deploy/SKILL.md' },
    ],
    type: 'agent_files_response',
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
      renderAgentFiles(
        { instructions: [], skills: [], type: 'agent_files_response' },
        { deviceId: 'dev1', sessionKey: 's1' },
      ),
    ).toBe('');
  });

  it('shows files once per conversation, then a reminder until they change or expire', () => {
    const first = renderAgentFiles(response, { deviceId: 'dev1', now: 0, sessionKey: 's1' });
    expect(first).toContain(
      '<project_instructions source="AGENTS.md" path="/repo/AGENTS.md">\nroot rules',
    );
    expect(first).toContain('- deploy: Deploy it (/repo/.agents/skills/deploy/SKILL.md)');

    const again = renderAgentFiles(response, { deviceId: 'dev1', now: 1000, sessionKey: 's1' });
    expect(again).not.toContain('root rules');
    expect(again).toContain('Already shown earlier in this conversation: /repo/AGENTS.md, 1 skill');

    // Another conversation, a changed file, or an expired entry shows it again.
    expect(renderAgentFiles(response, { deviceId: 'dev1', now: 1000, sessionKey: 's2' })).toContain(
      'root rules',
    );
    const changed = {
      ...response,
      instructions: [{ ...response.instructions[0], content: 'new rules' }],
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
        type: 'agent_files_response',
      },
      { deviceId: 'dev1' },
    );
    expect(text).toContain('pkg rules');
    expect(text).toContain('[Truncated. Read /repo/AGENTS.md on the device for the rest.]');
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
