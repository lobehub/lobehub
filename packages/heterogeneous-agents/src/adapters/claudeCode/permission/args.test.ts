import { describe, expect, it } from 'vitest';

import {
  buildClaudeCodePermissionArgs,
  CLAUDE_CODE_ALWAYS_ALLOWED_TOOLS,
  resolveClaudeCodePermissionMode,
} from './args';

const EXPECTED_ROOT_ALLOWED_TOOLS = 'Bash,Read,Write,Edit,MultiEdit,WebSearch,mcp__lobe_cc__*';
const EXPECTED_ALWAYS_ALLOWED_TOOLS =
  'mcp__lobe_cc__ask_user_question,mcp__lobe_cc__lobehub_search';

describe('buildClaudeCodePermissionArgs', () => {
  it('keeps every action allowed when the lab picked no mode', () => {
    expect(buildClaudeCodePermissionArgs({ isRoot: false })).toEqual([
      '--permission-mode',
      'bypassPermissions',
    ]);
    expect(buildClaudeCodePermissionArgs({ isRoot: true })).toEqual([
      '--permission-mode',
      'acceptEdits',
      '--allowed-tools',
      EXPECTED_ROOT_ALLOWED_TOOLS,
    ]);
  });

  it('runs a picked bypass exactly as without a mode, with nothing asking the host', () => {
    // Claude Code asks for its own safety checks even in bypass; over stdio
    // that became a card no one answers, holding unattended runs for hours.
    expect(buildClaudeCodePermissionArgs({ isRoot: false, mode: 'bypassPermissions' })).toEqual([
      '--permission-mode',
      'bypassPermissions',
    ]);
    expect(buildClaudeCodePermissionArgs({ isRoot: true, mode: 'bypassPermissions' })).toEqual([
      '--permission-mode',
      'acceptEdits',
      '--allowed-tools',
      EXPECTED_ROOT_ALLOWED_TOOLS,
    ]);
  });

  it('uses an explicit mcp__lobe_cc__* allow rule instead of bare mcp__* for root runs', () => {
    // ROOT CAUSE:
    //
    // In root containers/sandboxes where bypassPermissions falls back to
    // acceptEdits + --allowed-tools without --permission-prompt-tool, passing
    // bare `mcp__*` caused Claude Code to reject builtin MCP calls such as
    // `mcp__lobe_cc__lobehub_search` because allow rules require an explicit
    // server prefix (`mcp__<server>__*`).
    const args = buildClaudeCodePermissionArgs({ isRoot: true, mode: 'bypassPermissions' });
    const allowedTools = args[args.indexOf('--allowed-tools') + 1].split(',');

    expect(allowedTools).toContain('mcp__lobe_cc__*');
    expect(allowedTools).not.toContain('mcp__*');
  });

  it.each(['default', 'acceptEdits', 'auto', 'plan'] as const)(
    'starts in %s, allows the question and read-only search tools, asks over stdio and permits a later switch to bypass',
    (mode) => {
      expect(buildClaudeCodePermissionArgs({ isRoot: false, mode })).toEqual([
        '--permission-mode',
        mode,
        '--allowed-tools',
        EXPECTED_ALWAYS_ALLOWED_TOOLS,
        '--permission-prompt-tool',
        'stdio',
        '--allow-dangerously-skip-permissions',
      ]);
    },
  );

  it('never permits skipping permissions as root', () => {
    expect(buildClaudeCodePermissionArgs({ isRoot: true, mode: 'plan' })).toEqual([
      '--permission-mode',
      'plan',
      '--allowed-tools',
      EXPECTED_ALWAYS_ALLOWED_TOOLS,
      '--permission-prompt-tool',
      'stdio',
    ]);
  });

  it('keeps side-effecting lobehub_exec out of always-allowed tools', () => {
    expect(CLAUDE_CODE_ALWAYS_ALLOWED_TOOLS).toEqual([
      'mcp__lobe_cc__ask_user_question',
      'mcp__lobe_cc__lobehub_search',
    ]);
    expect(CLAUDE_CODE_ALWAYS_ALLOWED_TOOLS).not.toContain('mcp__lobe_cc__lobehub_exec');
  });
});

describe('buildClaudeCodePermissionArgs — no host to answer', () => {
  it('keeps a restrictive mode and lets print mode deny, never bypassing', () => {
    for (const mode of ['default', 'acceptEdits', 'auto', 'plan'] as const) {
      expect(buildClaudeCodePermissionArgs({ hostPrompts: false, isRoot: false, mode })).toEqual([
        '--permission-mode',
        mode,
      ]);
    }
  });
});

describe('resolveClaudeCodePermissionMode', () => {
  it('reports the root fallback only for bypass', () => {
    expect(resolveClaudeCodePermissionMode('bypassPermissions', true)).toEqual({
      fallback: 'root',
      mode: 'acceptEdits',
    });
    expect(resolveClaudeCodePermissionMode('plan', true)).toEqual({ mode: 'plan' });
    expect(resolveClaudeCodePermissionMode('bypassPermissions', false)).toEqual({
      mode: 'bypassPermissions',
    });
  });
});
