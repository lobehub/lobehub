import { describe, expect, it } from 'vitest';

import { lobeHubCliGuide } from './lobeHubCliGuide';

describe('lobeHubCliGuide', () => {
  it('forbids replacing the installed lh and logging in', () => {
    expect(lobeHubCliGuide).toContain('Never install, upgrade or replace `lh` globally');
    expect(lobeHubCliGuide).toContain('never run `lh login`');
  });

  it('does not forbid running a newer CLI outright', () => {
    expect(lobeHubCliGuide).not.toMatch(/never install it/);
  });

  it('names a one-off latest-CLI run when the installed lh is too old', () => {
    expect(lobeHubCliGuide).toContain('`pnpm --package @lobehub/cli@latest dlx lh …`');
    expect(lobeHubCliGuide).toContain('`npx -y -p @lobehub/cli@latest lh …`');
  });

  it('names the mcp alias and how a run asks for a connector', () => {
    expect(lobeHubCliGuide).toContain('`lh mcp` (same as `lh connector`)');
    expect(lobeHubCliGuide).toContain('`lh mcp request <identifier>');
  });

  it('documents lh device context and automatic <device_agent_files> on lh device exec', () => {
    expect(lobeHubCliGuide).toContain('`lh device context <deviceId> [path]`');
    expect(lobeHubCliGuide).toContain('`<device_agent_files>`');
  });

  it('documents one-time device passwords via lh device secret ask and type', () => {
    expect(lobeHubCliGuide).toContain('`lh device secret ask --terminal <name>');
    expect(lobeHubCliGuide).toContain('`lh device secret type <handle>');
  });

  it('documents lh device exec timeout and scoped search guidance', () => {
    expect(lobeHubCliGuide).toContain('105s timeout');
    expect(lobeHubCliGuide).toContain('--timeout <seconds>');
    expect(lobeHubCliGuide).toContain('prefer `rg` or `git grep`');
  });
});
