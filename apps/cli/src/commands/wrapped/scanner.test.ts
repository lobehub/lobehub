import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { scanLocalAgents } from './scanner';
import { WRAPPED_LOCAL_SCHEMA_VERSION } from './types';

const tmpDirs: string[] = [];

const makeTempHome = async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'lh-wrapped-test-'));
  tmpDirs.push(dir);
  return dir;
};

afterEach(async () => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()!;
    await rm(dir, { force: true, recursive: true });
  }
});

describe('lh wrapped local agent scanner', () => {
  it('scans local agent directories metadata-only and builds story signals', async () => {
    const home = await makeTempHome();

    // Seed fake Codex and Claude Code session files with 2026 timestamps
    const codexDir = path.join(home, '.codex/sessions/2026/12');
    await mkdir(codexDir, { recursive: true });
    const codexFile = path.join(codexDir, 'rollout-2026-12-20T02-15.jsonl');
    await writeFile(
      codexFile,
      `${JSON.stringify({ model: 'gpt-5.3-codex', type: 'session_meta' })}\n${JSON.stringify({ cached_input_tokens: 120_000 })}\n`,
      'utf8',
    );
    const ts2026 = new Date('2026-12-20T02:15:00Z');
    await utimes(codexFile, ts2026, ts2026);

    const claudeDir = path.join(home, '.claude/projects/demo');
    await mkdir(claudeDir, { recursive: true });
    const claudeFile = path.join(claudeDir, 'session-1.jsonl');
    await writeFile(claudeFile, '{"model":"claude-opus-4-6"}\n', 'utf8');
    await utimes(claudeFile, ts2026, ts2026);

    const payload = await scanLocalAgents({
      homeDir: home,
      includeStories: true,
      timezone: 'UTC',
      year: 2026,
    });

    expect(payload.schemaVersion).toBe(WRAPPED_LOCAL_SCHEMA_VERSION);
    expect(payload.year).toBe(2026);

    const codex = payload.agents.find((a) => a.id === 'local_codex');
    const claude = payload.agents.find((a) => a.id === 'local_claude_code');
    expect(codex).toBeDefined();
    expect(codex?.sessions).toBe(1);
    expect(codex?.activeDays).toBe(1);
    expect(codex?.lateNightSessions).toBe(1);
    expect(claude).toBeDefined();
    expect(claude?.sessions).toBe(1);

    const codexStory = payload.stories?.find((s) => s.agentId === 'local_codex');
    expect(codexStory).toBeDefined();
    expect(codexStory?.models[0]?.model).toBe('gpt-5.3-codex');
    expect(codexStory?.cachedInputTokens).toBeGreaterThanOrEqual(120_000);
    expect(codexStory?.latestDawnTime).toBe('02:15');
  });

  it('excludes prior-year session files from annual session, turn, and token counters', async () => {
    const home = await makeTempHome();

    const codexDir = path.join(home, '.codex/sessions/2025/12');
    await mkdir(codexDir, { recursive: true });
    const oldCodexFile = path.join(codexDir, 'rollout-2025-12-20T02-15.jsonl');
    await writeFile(oldCodexFile, '{"model":"gpt-5-codex"}\n'.repeat(100), 'utf8');
    const ts2025 = new Date('2025-12-20T02:15:00Z');
    await utimes(oldCodexFile, ts2025, ts2025);

    const payload = await scanLocalAgents({
      homeDir: home,
      includeStories: true,
      timezone: 'UTC',
      year: 2026,
    });

    const codex = payload.agents.find((a) => a.id === 'local_codex');
    expect(codex).toBeDefined();
    expect(codex?.sessions).toBe(0);
    expect(codex?.userTurns).toBe(0);
    expect(codex?.estimatedTokens).toBe(0);
    expect(codex?.activeDays).toBe(0);
    expect(codex?.dataBytes).toBeGreaterThan(0);
  });

  it('derives annual boundaries from the requested --tz timezone rather than process timezone', async () => {
    const home = await makeTempHome();

    const codexDir = path.join(home, '.codex/sessions/2026/12');
    await mkdir(codexDir, { recursive: true });
    // 2026-12-31T18:00:00Z is 2027-01-01 03:00 in Asia/Tokyo (must be excluded from 2026).
    const tokyo2027File = path.join(codexDir, 'rollout-newyear-tokyo.jsonl');
    await writeFile(tokyo2027File, '{"model":"gpt-5.3-codex"}\n', 'utf8');
    const tsTokyo2027 = new Date('2026-12-31T18:00:00Z');
    await utimes(tokyo2027File, tsTokyo2027, tsTokyo2027);

    // 2025-12-31T16:00:00Z is 2026-01-01 01:00 in Asia/Tokyo (must be included in 2026).
    const tokyo2026File = path.join(codexDir, 'rollout-jan1-tokyo.jsonl');
    await writeFile(tokyo2026File, '{"model":"gpt-5.3-codex"}\n', 'utf8');
    const tsTokyo2026 = new Date('2025-12-31T16:00:00Z');
    await utimes(tokyo2026File, tsTokyo2026, tsTokyo2026);

    const payload = await scanLocalAgents({
      homeDir: home,
      includeStories: true,
      timezone: 'Asia/Tokyo',
      year: 2026,
    });

    const codex = payload.agents.find((a) => a.id === 'local_codex');
    expect(codex?.sessions).toBe(1);
    expect(codex?.activeDays).toBe(1);
    expect(codex?.lateNightSessions).toBe(1);
    const story = payload.stories?.find((s) => s.agentId === 'local_codex');
    expect(story?.daily.map((d) => d.date)).toEqual(['2026-01-01']);
  });

  it('counts Claude Code subagent transcripts as subagentRuns instead of inflating parent sessions', async () => {
    const home = await makeTempHome();

    const projectDir = path.join(home, '.claude/projects/demo-repo');
    const subagentsDir = path.join(projectDir, 'session-1/subagents');
    await mkdir(subagentsDir, { recursive: true });

    const ts2026 = new Date('2026-06-15T10:00:00Z');
    const parentFile = path.join(projectDir, 'session-1.jsonl');
    const sub1 = path.join(subagentsDir, 'agent-a1.jsonl');
    const sub2 = path.join(subagentsDir, 'agent-b2.jsonl');

    await Promise.all([
      writeFile(parentFile, '{"model":"claude-opus-4-6"}\n', 'utf8'),
      writeFile(sub1, '{"model":"claude-sonnet-4-6"}\n', 'utf8'),
      writeFile(sub2, '{"model":"claude-sonnet-4-6"}\n', 'utf8'),
    ]);
    await Promise.all([
      utimes(parentFile, ts2026, ts2026),
      utimes(sub1, ts2026, ts2026),
      utimes(sub2, ts2026, ts2026),
    ]);

    const payload = await scanLocalAgents({
      homeDir: home,
      includeStories: false,
      timezone: 'UTC',
      year: 2026,
    });

    const claude = payload.agents.find((a) => a.id === 'local_claude_code');
    expect(claude).toBeDefined();
    expect(claude?.sessions).toBe(1);
    expect(claude?.subagentRuns).toBe(2);
    expect(claude?.userTurns).toBe(3);
  });
});
