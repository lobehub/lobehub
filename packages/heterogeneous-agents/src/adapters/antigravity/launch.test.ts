import { describe, expect, it } from 'vitest';

import { buildAntigravityAcpLaunch } from './launch';

describe('buildAntigravityAcpLaunch', () => {
  it('runs the ACP server with auto-approved tools and moves selectors into the session', () => {
    expect(
      buildAntigravityAcpLaunch([
        '--model',
        'gemini-4-neon-xhigh',
        '--effort=high',
        '--mode',
        'plan',
        '--add-dir',
        '/repo/shared',
      ]),
    ).toEqual({
      args: ['acp', '--dangerously-skip-permissions', '--add-dir', '/repo/shared'],
      effort: 'high',
      mode: 'plan',
      model: 'gemini-4-neon-xhigh',
    });
    expect(buildAntigravityAcpLaunch()).toEqual({
      args: ['acp', '--dangerously-skip-permissions'],
    });
  });

  it('does not repeat a user-supplied --dangerously-skip-permissions', () => {
    expect(buildAntigravityAcpLaunch(['--dangerously-skip-permissions']).args).toEqual([
      'acp',
      '--dangerously-skip-permissions',
    ]);
  });

  it.each([
    '--output-format=json',
    '--input-format',
    '--prompt-interactive=hello',
    '--remote-control',
    '--settings={}',
    '-i',
    '-p',
    '--continue',
    '--conversation=other',
    '--',
  ])('rejects %s, which LobeHub owns over ACP', (flag) => {
    expect(() => buildAntigravityAcpLaunch([flag])).toThrow('LobeHub manages');
  });

  it('rejects a selector flag without a value', () => {
    expect(() => buildAntigravityAcpLaunch(['--model'])).toThrow('needs a value');
  });

  it('appends --gemini-dir when a relay geminiDir option is active', () => {
    expect(
      buildAntigravityAcpLaunch(['--model', 'gemini-4-neon-xhigh', '--add-dir', '/repo/shared'], {
        geminiDir: '/store/antigravity/relay-gemini',
      }),
    ).toEqual({
      args: [
        'acp',
        '--dangerously-skip-permissions',
        '--gemini-dir',
        '/store/antigravity/relay-gemini',
        '--add-dir',
        '/repo/shared',
      ],
      model: 'gemini-4-neon-xhigh',
    });
  });

  it.each([
    ['--gemini-dir', '/custom'],
    ['--gemini-dir=/custom'],
    ['--gemini_dir', '/custom'],
    ['--gemini_dir=/custom'],
    ['--app-data-dir', 'custom'],
    ['--app_data_dir=custom'],
    ['--cli_dir_name=custom'],
  ])('rejects user %s when a relay geminiDir is active', (...extraArgs) => {
    expect(() =>
      buildAntigravityAcpLaunch(extraArgs, { geminiDir: '/store/antigravity/relay-gemini' }),
    ).toThrow('managed credential');
  });
});
