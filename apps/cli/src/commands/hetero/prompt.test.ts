import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { resolvePrompt } from './prompt';

const dirs: string[] = [];
const inputFile = async (value: unknown) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'lh-prompt-'));
  dirs.push(dir);
  const file = path.join(dir, 'input.json');
  await writeFile(file, JSON.stringify(value));
  return file;
};

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { force: true, recursive: true })));
});

describe('resolvePrompt — dispatch envelope', () => {
  it('takes the permission mode the run was dispatched with', async () => {
    const resolved = await resolvePrompt({
      inputJson: await inputFile({
        content: [{ text: 'hi', type: 'text' }],
        permissionMode: 'plan',
      }),
    });
    expect(resolved.permissionMode).toBe('plan');
    expect(resolved.prompt).toEqual([{ text: 'hi', type: 'text' }]);
  });

  it('ignores a mode it does not know, and envelopes without one', async () => {
    for (const permissionMode of ['dontAsk', undefined]) {
      const resolved = await resolvePrompt({
        inputJson: await inputFile({ content: [{ text: 'hi', type: 'text' }], permissionMode }),
      });
      expect(resolved.permissionMode).toBeUndefined();
    }
  });

  it('keeps the resume fallback next to the mode', async () => {
    const resolved = await resolvePrompt({
      inputJson: await inputFile({
        content: [{ text: 'hi', type: 'text' }],
        permissionMode: 'default',
        resumeFallback: [{ text: 'history + hi', type: 'text' }],
      }),
    });
    expect(resolved).toMatchObject({
      permissionMode: 'default',
      resumeFallbackPrompt: [{ text: 'history + hi', type: 'text' }],
    });
  });

  it('takes the Codex Plan switch', async () => {
    const resolved = await resolvePrompt({
      inputJson: await inputFile({
        collaborationMode: 'plan',
        content: [{ text: 'hi', type: 'text' }],
      }),
    });
    expect(resolved.collaborationMode).toBe('plan');
  });

  it('ignores a collaboration mode it does not know', async () => {
    const resolved = await resolvePrompt({
      inputJson: await inputFile({
        collaborationMode: 'execute',
        content: [{ text: 'hi', type: 'text' }],
      }),
    });
    expect(resolved.collaborationMode).toBeUndefined();
  });

  it('takes the appended system prompt and keeps it out of the turn', async () => {
    const resolved = await resolvePrompt({
      inputJson: await inputFile({
        content: [{ text: 'hi', type: 'text' }],
        systemPrompt: 'Answer in Chinese.',
      }),
    });
    expect(resolved).toMatchObject({
      prompt: [{ text: 'hi', type: 'text' }],
      systemPrompt: 'Answer in Chinese.',
    });
  });

  it('takes the permission denial switch only when it is exactly true', async () => {
    const take = async (denyToolPermissions: unknown) =>
      (
        await resolvePrompt({
          inputJson: await inputFile({
            content: [{ text: 'hi', type: 'text' }],
            denyToolPermissions,
          }),
        })
      ).denyToolPermissions;
    expect(await take(true)).toBe(true);
    expect(await take('true')).toBeUndefined();
  });

  it('takes caller tools and the builtin tool switch from the envelope', async () => {
    const callerTools = [
      {
        description: 'Run one CAD step.',
        name: 'cad_step',
        parameters: { properties: { op: { type: 'string' } }, required: ['op'], type: 'object' },
      },
    ];
    const resolved = await resolvePrompt({
      inputJson: await inputFile({
        builtinTools: 'none',
        callerTools,
        content: [{ text: 'hi', type: 'text' }],
      }),
    });
    expect(resolved).toMatchObject({ builtinTools: 'none', callerTools });
  });

  it('drops malformed caller tools and unknown builtin tool switches', async () => {
    const resolved = await resolvePrompt({
      inputJson: await inputFile({
        builtinTools: 'some',
        callerTools: [{ description: 'no name' }, { name: 'ok_tool' }, 'x'],
        content: [{ text: 'hi', type: 'text' }],
      }),
    });
    expect(resolved.builtinTools).toBeUndefined();
    expect(resolved.callerTools).toEqual([{ name: 'ok_tool' }]);
  });

  it('takes the runtimePrompt none switch and ignores any other value', async () => {
    const take = async (runtimePrompt: unknown) =>
      (
        await resolvePrompt({
          inputJson: await inputFile({ content: [{ text: 'hi', type: 'text' }], runtimePrompt }),
        })
      ).runtimePrompt;
    expect(await take('none')).toBe('none');
    expect(await take('default')).toBeUndefined();
    expect(await take(undefined)).toBeUndefined();
  });

  it('ignores a blank or non-string system prompt', async () => {
    for (const systemPrompt of ['  ', 42]) {
      const resolved = await resolvePrompt({
        inputJson: await inputFile({ content: [{ text: 'hi', type: 'text' }], systemPrompt }),
      });
      expect(resolved.systemPrompt).toBeUndefined();
    }
  });

  it('keeps brainExec with valid handSystemInfo and rejects malformed handSystemInfo', async () => {
    const valid = await resolvePrompt({
      inputJson: await inputFile({
        brainExec: {
          deviceName: 'MacBook Pro',
          handDeviceId: 'dev_hand_1',
          handSystemInfo: {
            arch: 'arm64',
            defaultShell: '/bin/zsh',
            desktopPath: '/Users/dev/Desktop',
            homePath: '/Users/dev',
            platform: 'darwin',
          },
          mode: 'local-system',
        },
        content: [{ text: 'hi', type: 'text' }],
      }),
    });
    expect(valid.brainExec).toEqual({
      deviceName: 'MacBook Pro',
      handDeviceId: 'dev_hand_1',
      handSystemInfo: {
        arch: 'arm64',
        defaultShell: '/bin/zsh',
        desktopPath: '/Users/dev/Desktop',
        homePath: '/Users/dev',
        platform: 'darwin',
      },
      mode: 'local-system',
    });

    const invalid = await resolvePrompt({
      inputJson: await inputFile({
        brainExec: {
          handDeviceId: 'dev_hand_1',
          handSystemInfo: { homePath: 123 },
          mode: 'local-system',
        },
        content: [{ text: 'hi', type: 'text' }],
      }),
    });
    expect(invalid.brainExec).toBeUndefined();
  });
});
