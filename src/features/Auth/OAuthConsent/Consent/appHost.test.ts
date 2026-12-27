import { describe, expect, it } from 'vitest';

import { answersProgramOnDevice, appHostOf } from './appHost';

const CLAUDE_CODE = 'https://claude.ai/oauth/claude-code-client-metadata';

describe('appHostOf', () => {
  it('shows web hosts and hides custom schemes', () => {
    expect(appHostOf('lca_app', 'https://sheafing.com/api/auth/callback')).toBe('sheafing.com');
    expect(appHostOf('lca_app', 'http://localhost:9876/callback')).toBe('localhost:9876');
    expect(appHostOf('lca_app', 'lobehub://oauth/callback')).toBeUndefined();
    expect(appHostOf('lca_app')).toBeUndefined();
  });

  it('shows whose client a URL client is, not where its answer goes', () => {
    expect(appHostOf(CLAUDE_CODE, 'http://localhost:53682/callback')).toBe('claude.ai');
    // Letters that look like others stay recognizable.
    expect(appHostOf('https://clаude.ai/client.json')).toBe('xn--clude-5ve.ai');
  });
});

describe('answersProgramOnDevice', () => {
  it('is about URL clients that listen on this computer', () => {
    for (const host of ['localhost:53682', '127.0.0.1:33418', '[::1]:80'])
      expect(answersProgramOnDevice(CLAUDE_CODE, `http://${host}/callback`), host).toBe(true);
    expect(answersProgramOnDevice(CLAUDE_CODE, 'https://claude.ai/callback')).toBe(false);
    expect(answersProgramOnDevice(CLAUDE_CODE)).toBe(false);
    expect(answersProgramOnDevice('lca_app', 'http://localhost:9876/callback')).toBe(false);
  });
});
