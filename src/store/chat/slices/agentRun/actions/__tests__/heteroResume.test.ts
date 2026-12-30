import type { ChatTopicMetadata } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import { getLatestHeteroSessionId } from '@/helpers/heteroSessionByWorkingDirectory';

import {
  resolveHeteroResume,
  resolveHeteroResumeWithCarryover,
} from '../transports/hetero/heteroResume';

describe('resolveHeteroResume', () => {
  const nativeKey = 'native:v1:claude-code';
  const resolveNative = (metadata: ChatTopicMetadata | undefined, cwd: string | undefined) =>
    resolveHeteroResume(metadata, cwd, { currentBindingKey: nativeKey });

  it('resumes from the session scoped to the current cwd', () => {
    const metadata: ChatTopicMetadata = {
      heteroSessionBindingKeyByWorkingDirectory: {
        '/Users/me/projA': nativeKey,
        '/Users/me/projB': nativeKey,
      },
      heteroSessionId: 'session-latest-other-cwd',
      heteroSessionIdByWorkingDirectory: {
        '/Users/me/projA': 'session-proj-a',
        '/Users/me/projB': 'session-proj-b',
      },
      workingDirectory: '/Users/me/projB',
    };

    expect(resolveNative(metadata, '/Users/me/projA')).toEqual({
      cwdChanged: false,
      resumeBindingKey: nativeKey,
      resumeSessionId: 'session-proj-a',
    });
  });

  it('resumes when saved cwd matches current cwd', () => {
    const metadata: ChatTopicMetadata = {
      heteroSessionBindingKey: nativeKey,
      heteroSessionId: 'session-123',
      workingDirectory: '/Users/me/projA',
    };

    expect(resolveNative(metadata, '/Users/me/projA')).toEqual({
      cwdChanged: false,
      resumeBindingKey: nativeKey,
      resumeSessionId: 'session-123',
    });
  });

  it('skips resume when saved cwd differs from current cwd', () => {
    const metadata: ChatTopicMetadata = {
      heteroSessionId: 'session-123',
      workingDirectory: '/Users/me/projA',
    };

    expect(resolveNative(metadata, '/Users/me/projB')).toEqual({
      cwdChanged: true,
      reason: 'cwd_changed',
      resumeSessionId: undefined,
    });
  });

  it('treats undefined current cwd as empty string (matches saved empty cwd)', () => {
    const metadata: ChatTopicMetadata = {
      heteroSessionBindingKey: nativeKey,
      heteroSessionId: 'session-123',
      workingDirectory: '',
    };

    expect(resolveNative(metadata, undefined)).toEqual({
      cwdChanged: false,
      resumeBindingKey: nativeKey,
      resumeSessionId: 'session-123',
    });
  });

  it('flags mismatch when saved cwd is non-empty but current cwd is undefined', () => {
    const metadata: ChatTopicMetadata = {
      heteroSessionId: 'session-123',
      workingDirectory: '/Users/me/projA',
    };

    expect(resolveNative(metadata, undefined)).toEqual({
      cwdChanged: true,
      reason: 'cwd_changed',
      resumeSessionId: undefined,
    });
  });

  it('resets legacy sessions that have no saved cwd', () => {
    // Legacy topics created before workingDirectory was persisted are unverifiable.
    // Passing the stale id through was the original bug — reset instead, and
    // let the next turn rebuild the session with a recorded cwd.
    const metadata: ChatTopicMetadata = {
      heteroSessionId: 'legacy-session',
    };

    expect(resolveNative(metadata, '/Users/me/any')).toEqual({
      cwdChanged: true,
      reason: 'missing_bound_cwd',
      resumeSessionId: undefined,
    });
  });

  it('returns no session when nothing is stored', () => {
    expect(resolveNative({}, '/Users/me/projA')).toEqual({
      cwdChanged: false,
      resumeSessionId: undefined,
    });
  });

  it('does not flag cwd change when there is no saved sessionId', () => {
    // cwd field lingering without a sessionId shouldn't trigger the toast;
    // there's nothing to skip resuming.
    const metadata: ChatTopicMetadata = {
      workingDirectory: '/Users/me/projA',
    };

    expect(resolveNative(metadata, '/Users/me/projB')).toEqual({
      cwdChanged: false,
      resumeSessionId: undefined,
    });
  });

  it('rejects a native session when its saved binding identity changed', () => {
    const metadata: ChatTopicMetadata = {
      heteroSessionBindingKey: 'native:v1:codex',
      heteroSessionId: 'session-123',
      workingDirectory: '/repo',
    };

    expect(resolveNative(metadata, '/repo')).toEqual({
      cwdChanged: false,
      reason: 'binding_changed',
      resumeSessionId: undefined,
    });
  });

  it('preserves a legacy native session without a binding key', () => {
    const metadata: ChatTopicMetadata = {
      heteroSessionId: 'legacy-native-session',
      workingDirectory: '/repo',
    };

    expect(resolveNative(metadata, '/repo')).toEqual({
      cwdChanged: false,
      resumeSessionId: 'legacy-native-session',
    });
  });

  it('rejects an explicit provider-bound session under native subscription auth', () => {
    const metadata: ChatTopicMetadata = {
      heteroSessionBindingKey: 'provider-binding:v1:old',
      heteroSessionId: 'provider-session',
      workingDirectory: '/repo',
    };

    expect(resolveNative(metadata, '/repo')).toEqual({
      cwdChanged: false,
      reason: 'binding_changed',
      resumeSessionId: undefined,
    });
  });

  it('passes the saved binding key to Desktop main for authoritative provider resolution', () => {
    const metadata: ChatTopicMetadata = {
      heteroSessionBindingKey: 'provider-binding:v1:old',
      heteroSessionId: 'session-123',
      workingDirectory: '/repo',
    };

    expect(resolveHeteroResume(metadata, '/repo', { providerBinding: true })).toEqual({
      cwdChanged: false,
      resumeBindingKey: 'provider-binding:v1:old',
      resumeSessionId: 'session-123',
    });
  });

  it('lets Desktop main reject a legacy session without a provider binding key', () => {
    const metadata: ChatTopicMetadata = {
      heteroSessionId: 'legacy-session',
      workingDirectory: '/repo',
    };

    expect(resolveHeteroResume(metadata, '/repo', { providerBinding: true })).toEqual({
      cwdChanged: false,
      resumeBindingKey: undefined,
      resumeSessionId: 'legacy-session',
    });
  });
});

describe('resolveHeteroResumeWithCarryover', () => {
  const nativeKey = 'native:v1:claude-code';
  // A topic just moved from device A: its session waits in the carryover.
  const moved: ChatTopicMetadata = {
    boundDeviceId: 'device-b',
    heteroSessionCarryover: {
      fromDeviceId: 'device-a',
      heteroSessionBindingKeyByWorkingDirectory: { '/Users/me/repo': nativeKey },
      heteroSessionId: 'session-latest',
      heteroSessionIdByWorkingDirectory: { '/Users/me/repo': 'session-on-a' },
      workingDirectory: '/Users/me/repo',
    },
  };
  const resolve = (
    metadata: ChatTopicMetadata,
    agentType: string | undefined,
    currentBindingKey = nativeKey,
  ) =>
    resolveHeteroResumeWithCarryover(metadata, '/home/b/checkout', {
      agentType,
      currentBindingKey,
    });

  it("resumes Claude Code from the moved session under the new machine's cwd", () => {
    expect(resolve(moved, 'claude-code')).toEqual({
      cwdChanged: false,
      resumeBindingKey: nativeKey,
      resumeSessionId: 'session-on-a',
    });
  });

  it('prefers a session the topic already has on this machine', () => {
    const metadata: ChatTopicMetadata = {
      ...moved,
      heteroSessionIdByWorkingDirectory: { '/home/b/checkout': 'session-on-b' },
    };

    expect(resolve(metadata, 'claude-code').resumeSessionId).toBe('session-on-b');
  });

  it('starts other agents fresh, leaving history to the executor', () => {
    expect(resolve(moved, 'codex').resumeSessionId).toBeUndefined();
  });

  it('ignores the carryover when no agent is about to run', () => {
    expect(resolve(moved, undefined).resumeSessionId).toBeUndefined();
  });

  it('starts fresh when the auth binding changed since the session was made', () => {
    expect(resolve(moved, 'claude-code', 'native:v1:other').resumeSessionId).toBeUndefined();
  });
});

describe('resolveHeteroResumeWithCarryover after a directory switch on the same machine', () => {
  const nativeKey = 'native:v1:claude-code';
  // Ran in /repo, then the picker switched the topic to /worktree-b: the live
  // session id is cleared, the per-cwd map keeps /repo's session.
  const switched: ChatTopicMetadata = {
    heteroSessionBindingKeyByWorkingDirectory: { '/repo': nativeKey },
    heteroSessionIdByWorkingDirectory: { '/repo': 'session-repo' },
    workingDirectory: '/worktree-b',
  };
  const resolve = (
    metadata: ChatTopicMetadata,
    agentType: string | undefined,
    cwd = '/worktree-b',
    currentBindingKey = nativeKey,
  ) => resolveHeteroResumeWithCarryover(metadata, cwd, { agentType, currentBindingKey });

  it('resumes Claude Code from the session of the directory it left', () => {
    expect(resolve(switched, 'claude-code')).toEqual({
      cwdChanged: false,
      resumeBindingKey: nativeKey,
      resumeSessionId: 'session-repo',
    });
  });

  it('resumes Claude Code from a legacy session pinned to another directory', () => {
    const legacy: ChatTopicMetadata = {
      heteroSessionId: 'session-legacy',
      workingDirectory: '/repo',
    };

    expect(resolve(legacy, 'claude-code')).toEqual({
      cwdChanged: false,
      resumeSessionId: 'session-legacy',
    });
  });

  it('resumes the Codex thread of the directory it left in the new one', () => {
    const codexKey = 'native:v1:codex';
    const metadata: ChatTopicMetadata = {
      heteroSessionBindingKeyByWorkingDirectory: { '/repo': codexKey },
      heteroSessionIdByWorkingDirectory: { '/repo': 'thread-repo' },
      workingDirectory: '/worktree-b',
    };

    expect(resolve(metadata, 'codex', '/worktree-b', codexKey)).toEqual({
      cwdChanged: false,
      resumeBindingKey: codexKey,
      resumeSessionId: 'thread-repo',
    });
    expect(
      resolve(metadata, 'codex', '/worktree-b', 'native:v1:other').resumeSessionId,
    ).toBeUndefined();
  });

  it('starts other agents fresh without reporting a cwd reset', () => {
    const legacy: ChatTopicMetadata = { heteroSessionId: 'thread-a', workingDirectory: '/repo' };

    expect(resolve(legacy, 'opencode')).toEqual({
      cwdChanged: false,
      reason: 'cwd_changed',
      resumeSessionId: undefined,
    });
  });

  it('keeps the directory its own session when it has one', () => {
    const metadata: ChatTopicMetadata = {
      ...switched,
      heteroSessionIdByWorkingDirectory: {
        '/repo': 'session-repo',
        '/worktree-b': 'session-b',
      },
    };

    expect(resolve(metadata, 'claude-code').resumeSessionId).toBe('session-b');
  });

  it('starts fresh when the auth binding changed since the session was made', () => {
    expect(
      resolve(switched, 'claude-code', '/worktree-b', 'native:v1:other').resumeSessionId,
    ).toBeUndefined();
  });

  it('only looks elsewhere when an agent is about to run', () => {
    expect(resolve(switched, undefined).resumeSessionId).toBeUndefined();
  });
});

describe('resolveHeteroResumeWithCarryover with sessions in several other directories', () => {
  const nativeKey = 'native:v1:claude-code';
  // Ran in /a, then /b, then switched to /c: both sessions stay in the map, and
  // its key order is not a reliable record of which one ran last.
  const switchedTwice: ChatTopicMetadata = {
    heteroSessionBindingKeyByWorkingDirectory: { '/a': nativeKey, '/b': nativeKey },
    heteroSessionIdByWorkingDirectory: { '/a': 'session-a', '/b': 'session-b' },
    workingDirectory: '/c',
  };
  const resolve = (agentType: string, latestSessionId?: string) =>
    resolveHeteroResumeWithCarryover(switchedTwice, '/c', {
      agentType,
      currentBindingKey: nativeKey,
      latestSessionId,
    });

  it.each(['claude-code', 'codex'])(
    '%s resumes the session the latest reply ran under, not the first map entry',
    (agentType) => {
      expect(resolve(agentType, 'session-b').resumeSessionId).toBe('session-b');
    },
  );

  it('starts fresh with the recent turns when the latest session is not known', () => {
    expect(resolve('claude-code')).toEqual({ cwdChanged: false, resumeSessionId: undefined });
  });

  it('starts fresh when the latest reply ran under a session no directory here holds', () => {
    expect(resolve('codex', 'session-in-cloud')).toEqual({
      cwdChanged: false,
      resumeSessionId: undefined,
    });
  });
});

describe('getLatestHeteroSessionId', () => {
  it('reads the session stamped on the most recent reply', () => {
    expect(
      getLatestHeteroSessionId([
        { metadata: { heteroSessionId: 'session-a' } },
        { metadata: { heteroSessionId: 'session-b' } },
        { metadata: {} },
        {},
      ]),
    ).toBe('session-b');
    expect(getLatestHeteroSessionId(undefined)).toBeUndefined();
  });
});
