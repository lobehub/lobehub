import { describe, expect, it } from 'vitest';

import { buildCloudHeteroContext } from '../cloudHeteroContext';

describe('buildCloudHeteroContext', () => {
  it('describes the ephemeral box at /workspace when no placement is given', () => {
    const context = buildCloudHeteroContext({ repos: ['lobehub/lobehub'] });

    expect(context).toContain('Your working directory is `/workspace`');
    expect(context).toContain('This sandbox is **ephemeral**');
    expect(context).toContain('- `/workspace/lobehub`');
  });

  it('renders an explicit ephemeral placement exactly like no placement', () => {
    const repos = ['lobehub/lobehub'];

    expect(buildCloudHeteroContext({ repos, sandbox: { mode: 'ephemeral' } })).toBe(
      buildCloudHeteroContext({ repos }),
    );
  });

  it('describes a persistent instance by its place in the workspace, never by an absolute path', () => {
    const context = buildCloudHeteroContext({
      repos: ['lobehub/lobehub'],
      sandbox: { cwd: 'lobehub-main', mode: 'persistent' },
    });

    expect(context).toContain('Your working directory is `lobehub-main`');
    expect(context).toContain('environment directory');
    expect(context).toContain('- `./lobehub`');
    expect(context).not.toContain('/workspace');
    expect(context).not.toContain('ephemeral');
    // Code still has to reach the remote.
    expect(context).toContain('**Always commit and push**');
  });

  it('describes a drive folder as a folder on the network drive', () => {
    const context = buildCloudHeteroContext({
      repos: ['lobehub/lobehub'],
      sandbox: { cwd: 'reports', mode: 'drive' },
    });

    expect(context).toContain('`reports`, a folder on the user');
    expect(context).toContain('installed packages do not carry over');
    expect(context).not.toContain('/workspace');
  });

  it('puts the learned expertise right after the agent static context', () => {
    const context = buildCloudHeteroContext({
      agentSystemContext: 'Follow the repo rules.',
      expertiseContext: '<expertise>P-01</expertise>',
      repos: [],
    });

    expect(context.startsWith('Follow the repo rules.\n\n<expertise>P-01</expertise>\n\n')).toBe(
      true,
    );
    expect(context.indexOf('<expertise>')).toBeLessThan(context.indexOf('## Cloud Workspace'));
  });
});
