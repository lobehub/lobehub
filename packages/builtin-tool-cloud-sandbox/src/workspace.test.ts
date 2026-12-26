import { describe, expect, it } from 'vitest';

import { formatSandboxStoragePromptVariables } from './workspace';

describe('formatSandboxStoragePromptVariables', () => {
  it('tells a temporary run it is discarded after use, and what it suits', () => {
    const { sandbox_session_files, sandbox_workspace } = formatSandboxStoragePromptVariables();

    expect(sandbox_session_files).toBe('- Files from previous sessions may not persist');
    expect(sandbox_workspace).toContain('This is a temporary sandbox, discarded after use');
    expect(sandbox_workspace).toContain('It suits coding on a repository');
    // A deployment without persistence must not be pointed at a drive.
    expect(sandbox_workspace).not.toMatch(/drive/i);
    expect(formatSandboxStoragePromptVariables({ mode: 'ephemeral' })).toEqual(
      formatSandboxStoragePromptVariables(),
    );
  });

  // Only uploads are synced again after a recycle. A prompt that promised files
  // back let a draft live in `/tmp` until a later turn found it gone.
  it('names the places a temporary sandbox loses and promises nothing back', () => {
    const { sandbox_workspace: prompt } = formatSandboxStoragePromptVariables();

    expect(prompt).not.toContain('files will be recreated');
    for (const place of ['working directory', '`/tmp`', '`/root`']) expect(prompt).toContain(place);
    expect(prompt).toContain('nothing you wrote is restored');
    expect(prompt).toContain('Only files the user uploaded in this conversation are synced again');
    expect(prompt).not.toContain('cloned again');
  });

  it('says a recycled checkout comes back without uncommitted changes', () => {
    const { sandbox_workspace: prompt } = formatSandboxStoragePromptVariables({
      repositories: [{ repository: 'lobehub/lobehub' }],
    });

    expect(prompt).toContain('cloned again without your uncommitted changes');
  });

  it('sends unfinished drafts to a document, or an export, before the turn ends', () => {
    const { sandbox_workspace: prompt } = formatSandboxStoragePromptVariables();

    expect(prompt).toContain('before you end your turn, finished or not');
    expect(prompt).toContain('`createDocument`');
    expect(prompt).toContain('`scope: "currentTopic"`');
    expect(prompt).toContain('`exportFile`');
  });

  it('has a later turn continue from the saved copy before redoing the work', () => {
    const { sandbox_workspace: prompt } = formatSandboxStoragePromptVariables();

    expect(prompt).toContain('continue from the saved document or the Download URL');
    expect(prompt).toContain('tell the user before regenerating it');
  });

  it('keeps the temporary-sandbox rules out of a persistent run', () => {
    for (const mode of ['drive', 'persistent'] as const) {
      const { sandbox_workspace: prompt } = formatSandboxStoragePromptVariables({ mode });

      expect(prompt).not.toContain('before you end your turn, finished or not');
      expect(prompt).not.toContain('nothing you wrote is restored');
    }
  });

  it('tells a persistent run to work where it starts rather than in scratch space', () => {
    const { sandbox_workspace: prompt } = formatSandboxStoragePromptVariables({
      cwd: 'hello-dev',
      mode: 'persistent',
    });

    expect(prompt).toContain('`hello-dev`');
    expect(prompt).toContain('Every call starts you in that directory');
    expect(prompt).toContain('scratch directory');
  });

  it('says the same about placement when no subdirectory was chosen', () => {
    const { sandbox_workspace: prompt } = formatSandboxStoragePromptVariables({
      mode: 'persistent',
    });

    expect(prompt).toContain('Every call starts you in that directory');
  });

  it('describes a built instance by where its commands actually start', () => {
    // The checkout lives on local disk and the session saves it into the
    // instance's directory, so a prompt that names the volume directory as the
    // working directory disagrees with `pwd` — and a model that notices goes
    // hunting for the "real" one.
    const { sandbox_workspace: prompt } = formatSandboxStoragePromptVariables({
      cwd: 'r18-copy',
      mode: 'persistent',
      workingDir: '/root/work',
    });

    expect(prompt).toContain('You start in `/root/work`');
    expect(prompt).toContain('`r18-copy`');
    expect(prompt).toContain('Do not move the task there');
    expect(prompt).not.toContain('Your working directory is `r18-copy`');
  });
});

describe('the three placements a run can have', () => {
  it('names a drive folder as a folder on the network drive', () => {
    const { sandbox_workspace: prompt } = formatSandboxStoragePromptVariables({
      cwd: 'reports',
      mode: 'drive',
    });

    expect(prompt).toContain("`reports`, a folder on the user's **network drive**");
    expect(prompt).toContain('Keep to this folder');
    // A drive restores nothing but files, so the model must not count on
    // installed packages being there next time.
    expect(prompt).toContain('packages you install');
    expect(prompt).not.toContain('environment directory');
  });

  it('names the drive root when no folder narrows it', () => {
    const { sandbox_workspace: prompt } = formatSandboxStoragePromptVariables({ mode: 'drive' });

    expect(prompt).toContain("the root of the user's **network drive**");
    expect(prompt).toContain('its own subfolder');
  });

  // The persistent sandbox is for everyday work; coding belongs in the
  // temporary one, where dependencies and build output cost no drive space.
  it('tells a drive run it is for everyday tasks, and to send coding to the Cloud Sandbox', () => {
    const { sandbox_workspace: prompt } = formatSandboxStoragePromptVariables({
      cwd: 'reports',
      mode: 'drive',
    });

    expect(prompt).toContain('meant for everyday tasks');
    expect(prompt).toContain('It is not meant for coding');
    expect(prompt).toContain('switch this conversation to the Cloud Sandbox');
  });

  it('names an instance as an environment directory whose packages come back', () => {
    const { sandbox_workspace: prompt } = formatSandboxStoragePromptVariables({
      cwd: 'notes-env',
      mode: 'persistent',
    });

    expect(prompt).toContain('`notes-env`, an **environment directory**');
    expect(prompt).not.toContain('network drive**:');
  });

  it('persists files in both persistent placements and not in the temporary one', () => {
    const persisted = '- Files in your working directory persist across sessions';

    expect(formatSandboxStoragePromptVariables({ mode: 'drive' }).sandbox_session_files).toContain(
      persisted,
    );
    expect(
      formatSandboxStoragePromptVariables({ mode: 'persistent' }).sandbox_session_files,
    ).toContain(persisted);
    expect(
      formatSandboxStoragePromptVariables({ mode: 'ephemeral' }).sandbox_session_files,
    ).not.toContain(persisted);
  });
});

describe('the repositories of the environment', () => {
  it('tells a temporary run which repository its working directory checks out', () => {
    const { sandbox_workspace } = formatSandboxStoragePromptVariables({
      repositories: [{ ref: 'canary', repository: 'lobehub/lobehub' }],
    });

    expect(sandbox_workspace).toContain(
      'Your working directory is a checkout of `lobehub/lobehub` (`canary`)',
    );
    expect(sandbox_workspace).toContain('AGENTS.md');
  });

  it('lists several side by side and says the top is not a repository', () => {
    const { sandbox_workspace } = formatSandboxStoragePromptVariables({
      repositories: [
        { folder: 'lobehub', repository: 'lobehub/lobehub' },
        { folder: 'lobe-ui', repository: 'lobehub/lobe-ui' },
      ],
    });

    expect(sandbox_workspace).toContain('checks out 2 repositories side by side');
    expect(sandbox_workspace).toContain('`lobehub/` — `lobehub/lobehub`');
    expect(sandbox_workspace).toContain('`lobe-ui/` — `lobehub/lobe-ui`');
    expect(sandbox_workspace).toContain('The working directory itself is not a git repository');
  });

  it('adds the same lines on a persistent run', () => {
    const { sandbox_workspace } = formatSandboxStoragePromptVariables({
      mode: 'persistent',
      repositories: [
        { folder: 'a', repository: 'o/a' },
        { folder: 'b', repository: 'o/b' },
      ],
    });

    expect(sandbox_workspace).toContain('environment directory');
    expect(sandbox_workspace).toContain('`b/` — `o/b`');
  });

  it('says nothing about repositories when there are none', () => {
    const { sandbox_workspace } = formatSandboxStoragePromptVariables();
    expect(sandbox_workspace).not.toContain('side by side');
    expect(sandbox_workspace).not.toContain('checkout of');
  });
});
