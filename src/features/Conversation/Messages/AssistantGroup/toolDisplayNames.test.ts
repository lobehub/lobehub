import { registerBuiltinToolCopies } from '@lobechat/builtin-tools/toolCopy';
import { describe, expect, it } from 'vitest';

import { LOADING_FLAT } from '@/const/message';
import type { AssistantContentBlock } from '@/types/index';

import enChat from '../../../../../locales/en-US/chat.json';
import zhChat from '../../../../../locales/zh-CN/chat.json';
import { toRunningDisplayNameKey } from './constants';
import {
  areWorkflowToolsComplete,
  formatReasoningDuration,
  getBuiltinApiLabel,
  getToolDisplayName,
  getWorkflowStreamingHeadlineState,
  getWorkflowSummaryText,
  shapeProseForWorkflowHeadline,
} from './toolDisplayNames';

const blk = (p: Partial<AssistantContentBlock> & { id: string }): AssistantContentBlock =>
  ({ content: '', ...p }) as AssistantContentBlock;

describe('tool display names', () => {
  it('reads a running lh goal step as the goal step, not a raw command', () => {
    const goalCall = (
      command: string,
      result?: { content: string; error?: unknown; state?: unknown },
    ) =>
      blk({
        id: 'goal',
        tools: [
          {
            apiName: 'Bash',
            arguments: JSON.stringify({ command, description: 'Create LobeHub goal' }),
            id: 'toolu_goal',
            identifier: 'claude-code',
            result,
          } as any,
        ],
      });

    // The plugin namespace is not loaded here, so labels resolve to their keys.
    expect(
      getWorkflowStreamingHeadlineState([
        goalCall('lh goal create "Fog report" --conversation --json'),
      ]),
    ).toMatchObject({
      fallbackTool: 'builtins.goalCommand.create.loading Fog report',
      kind: 'tool',
    });
    expect(
      getWorkflowStreamingHeadlineState([
        goalCall('lh goal create "Fog report" --conversation --json', { content: '{}' }),
      ]),
    ).toMatchObject({ fallbackTool: 'builtins.goalCommand.create.completed Fog report' });
    expect(
      getWorkflowStreamingHeadlineState([
        goalCall('lh goal create "Fog report" --conversation --json', {
          content: 'Error: An operation-bound token is required',
          error: { message: 'exit 1' },
        }),
      ]),
    ).toMatchObject({ fallbackTool: 'builtins.goalCommand.create.failed Fog report' });
    // A shell step can report failure only through its run state; the headline
    // used to read "completed" then.
    expect(
      getWorkflowStreamingHeadlineState([
        goalCall('lh goal create "Fog report" --conversation --json', {
          content: 'error: unknown option',
          state: { exitCode: 1, success: false },
        }),
      ]),
    ).toMatchObject({ fallbackTool: 'builtins.goalCommand.create.failed Fog report' });
    expect(
      getWorkflowStreamingHeadlineState([
        goalCall('lh goal plan goal_1 --token t --file plan.json --json'),
      ]),
    ).toMatchObject({ fallbackTool: 'builtins.goalCommand.plan.loading' });
  });

  it('uses friendly labels for Codex tool api names', () => {
    expect(getToolDisplayName('command_execution')).toBe('Ran a command');
    expect(getToolDisplayName('file_change')).toBe('Edited a file');
    expect(getToolDisplayName('mcp_tool_call')).toBe('Called MCP tool');
    expect(getToolDisplayName('todo_list')).toBe('Updated todos');
    expect(getToolDisplayName('web_search')).toBe('Searched the web');
  });

  it('summarises a workflow as the total call count only', () => {
    const summary = getWorkflowSummaryText([
      blk({
        id: '0',
        tools: [
          { apiName: 'command_execution', id: 'tool-1', result: { content: 'ok' } } as any,
          { apiName: 'command_execution', id: 'tool-2', result: { content: 'ok' } } as any,
          { apiName: 'file_change', id: 'tool-3', result: { content: 'ok' } } as any,
        ],
      }),
      blk({
        id: '1',
        tools: [{ apiName: 'web_search', id: 'tool-4', result: { content: 'ok' } } as any],
      }),
    ]);

    // No per-tool breakdown in the fold — the expanded list already has it.
    expect(summary).toBe('4 calls');
  });

  it('counts a single call too, instead of naming the tool', () => {
    const summary = getWorkflowSummaryText([
      blk({ id: '0', tools: [{ apiName: 'command_execution', id: 'tool-1' }] as any }),
    ]);

    // Plural form depends on the active language (the test i18n runs zh rules).
    expect(summary).toMatch(/^1 calls?$/);
  });

  it('falls back to reasoning time when a workflow has no tool calls', () => {
    const summary = getWorkflowSummaryText([
      blk({ id: '0', reasoning: { content: '', duration: 21_000 } as any }),
    ]);

    expect(summary).toBe('Thought for 21s');
  });

  it('uses friendly labels for Linear MCP tool names', () => {
    expect(getToolDisplayName('mcp__claude_ai_Linear__save_issue')).toBe('Linear · Save issue');
    expect(getToolDisplayName('mcp__linear-server__get_issue')).toBe('Linear · Get issue');
  });

  it('uses friendly labels for the in-app browser MCP tool names', () => {
    // Title-casing the wire name yields "Mcp  lobe cc  browser navigate".
    // Past tense: the summary reports what already ran, not an offer to run it.
    expect(getToolDisplayName('mcp__lobe_cc__browser_navigate')).toBe('Opened page');
    expect(getToolDisplayName('mcp__lobe_cc__browser_screenshot')).toBe('Captured screenshot');
    expect(getToolDisplayName('mcp__lobe_cc__browser_read_page')).toBe('Read page text');
    // `snapshot` returns the a11y tree — say what the agent got, not the wire name.
    expect(getToolDisplayName('mcp__lobe_cc__browser_snapshot')).toBe('Read page elements');
  });

  it('reads a call in progress as in progress, and a settled one as done', () => {
    const headline = (tool: Record<string, unknown>) =>
      getWorkflowStreamingHeadlineState([
        blk({ id: '0', tools: [{ arguments: '{}', id: 'tool-1', ...tool } as any] }),
      ]);
    const execute = { apiName: 'execute', identifier: 'some-database' };

    expect(headline(execute)).toMatchObject({ fallbackTool: 'Running an operation' });
    expect(headline({ ...execute, result: { content: LOADING_FLAT } })).toMatchObject({
      fallbackTool: 'Running an operation',
    });
    expect(headline({ ...execute, result: { content: 'ok' } })).toMatchObject({
      fallbackTool: 'Ran an operation',
    });
    // Stopped before it returned anything: no longer running.
    expect(headline({ ...execute, intervention: { status: 'aborted' } })).toMatchObject({
      fallbackTool: 'Ran an operation',
    });
    expect(headline({ apiName: 'mcp__lobe_cc__browser_navigate' })).toMatchObject({
      fallbackTool: 'Opening page',
    });
  });

  it('reads the copy a tool registered for itself, by where the call stands', () => {
    registerBuiltinToolCopies({
      'downstream-tool': {
        'en-US': {
          apis: { execute: { action: 'Run SQL', running: 'Running SQL', settled: 'Ran SQL' } },
          title: 'Downstream tool',
        },
      },
    });
    const headline = (tool: Record<string, unknown>) =>
      getWorkflowStreamingHeadlineState([
        blk({
          id: '0',
          tools: [{ arguments: '{}', id: 'tool-1', identifier: 'downstream-tool', ...tool } as any],
        }),
      ]);

    expect(headline({ apiName: 'execute' })).toMatchObject({ fallbackTool: 'Running SQL' });
    expect(headline({ apiName: 'execute', result: { content: 'ok' } })).toMatchObject({
      fallbackTool: 'Ran SQL',
    });
    expect(headline({ apiName: 'execute', intervention: { status: 'rejected' } })).toMatchObject({
      fallbackTool: 'Run SQL',
    });
    expect(headline({ apiName: 'execute', intervention: { status: 'pending' } })).toMatchObject({
      fallbackTool: 'Run SQL',
    });
    // An API it registered nothing for keeps the shared copy, which must not read as done
    // while the call waits for approval.
    expect(headline({ apiName: 'search', intervention: { status: 'pending' } })).toMatchObject({
      fallbackTool: 'Searching the web',
    });
    expect(headline({ apiName: 'search' })).toMatchObject({ fallbackTool: 'Searching the web' });
  });

  it('calls `execute` a calculation only for the calculator', () => {
    expect(getToolDisplayName('execute', { identifier: 'builtin-calculator' })).toBe(
      'Executed calculation',
    );
    // Messages stored before the tool was renamed.
    expect(getToolDisplayName('execute', { identifier: 'lobe-calculator', isRunning: true })).toBe(
      'Executing calculation',
    );
    expect(getToolDisplayName('execute', { identifier: 'some-database' })).toBe('Ran an operation');
  });

  it.each([
    ['en-US', enChat],
    ['zh-CN', zhChat],
  ])('has in-progress copy for every label in %s', (_, locale) => {
    const copy = locale as Record<string, string>;
    const settledKeys = Object.keys(copy).filter((key) =>
      key.startsWith('workflow.toolDisplayName.'),
    );
    expect(settledKeys.length).toBeGreaterThan(0);

    const missing = settledKeys.filter((key) => {
      const running = copy[toRunningDisplayNameKey(key)];
      return !running || running === copy[key];
    });
    expect(missing).toEqual([]);
  });

  it('uses friendly labels for Brain-Hand MCP proxy tool names', () => {
    expect(getToolDisplayName('mcp__lobe_cc__read_file')).toBe('Read a file');
    expect(getToolDisplayName('mcp__lobe_cc__read_file', { isRunning: true })).toBe(
      'Reading a file',
    );
    expect(getToolDisplayName('mcp__lobe_cc__edit_file')).toBe('Edited a file');
    expect(getToolDisplayName('mcp__lobe_cc__write_file')).toBe('Wrote a file');
    expect(getToolDisplayName('mcp__lobe_cc__run_command')).toBe('Ran a command');
    expect(getToolDisplayName('mcp__lobe_cc__export_file')).toBe('Exported file');
    expect(getToolDisplayName('mcp__lobe_cc__export_file', { isRunning: true })).toBe(
      'Exporting file',
    );
    const mockTranslate = (key: string) =>
      ({
        'builtins.claude-code.apiName.Bash': 'Run command',
        'builtins.claude-code.apiName.Edit': 'Edit file',
        'builtins.claude-code.apiName.Read': 'Read file',
        'builtins.claude-code.apiName.Write': 'Write file',
        'builtins.lobe-cloud-sandbox.apiName.exportFile': 'Export file',
      })[key] ?? '';
    expect(
      getBuiltinApiLabel(mockTranslate, 'claude-code', 'mcp__lobe_cc__read_file', 'settled'),
    ).toBe('Read file');
    expect(
      getBuiltinApiLabel(mockTranslate, 'claude-code', 'mcp__lobe_cc__edit_file', 'settled'),
    ).toBe('Edit file');
    expect(
      getBuiltinApiLabel(mockTranslate, 'claude-code', 'mcp__lobe_cc__run_command', 'settled'),
    ).toBe('Run command');
    expect(
      getBuiltinApiLabel(mockTranslate, 'claude-code', 'mcp__lobe_cc__write_file', 'settled'),
    ).toBe('Write file');
    expect(
      getBuiltinApiLabel(mockTranslate, 'claude-code', 'mcp__lobe_cc__export_file', 'settled'),
    ).toBe('Export file');
  });

  it('leaves unknown MCP tools on the title-case fallback', () => {
    expect(getToolDisplayName('mcp__lobe_cc__something_else')).toBe('Mcp__lobe_cc__something_else');
  });
});

describe('shapeProseForWorkflowHeadline', () => {
  it('does not split on dot inside Node.js in CJK prose', () => {
    const s =
      '我来帮您搜索 Node.js 24 的发布说明并撰写一份全面的技术总结。首先，我需要激活必要的工具来进行搜索和文件操作。';
    const out = shapeProseForWorkflowHeadline(s);
    expect(out).toContain('Node.js 24');
    expect(out).toContain('技术总结');
    expect(out).not.toMatch(/^我来帮您搜索 Node\.?\s*$/i);
  });

  it('uses Latin sentence dot when no CJK', () => {
    const s = 'Search Node.js 24 release notes. Then crawl docs.';
    const out = shapeProseForWorkflowHeadline(s);
    expect(out).toContain('Node.js 24');
    expect(out).toContain('release notes');
    expect(out).not.toContain('Then crawl');
  });
});

describe('reasoning headline extraction', () => {
  it('uses the last markdown heading for a trailing thinking-only block', () => {
    const state = getWorkflowStreamingHeadlineState([
      blk({
        id: '0',
        content: '',
        reasoning: {
          content:
            '# Initial framing\n\nSome details.\n\n## Search release notes\n\nMore details.\n\n### Finalize patch plan',
        } as any,
      }),
    ]);

    expect(state).toEqual({
      kind: 'thinking',
      reasoningTitle: 'Finalize patch plan',
    });
  });

  it('prefers tool state when the trailing block has tools', () => {
    const state = getWorkflowStreamingHeadlineState([
      blk({
        id: '0',
        reasoning: {
          content: '### Search release notes',
        } as any,
      }),
      blk({
        id: '1',
        tools: [
          {
            apiName: 'search',
            arguments: '{"query":"Node.js 24"}',
            result: {
              state: { workflowHeadline: { stepMessage: 'Searching release notes' } },
            },
          } as any,
        ],
      }),
    ]);

    expect(state).toEqual({
      explicitStep: 'Searched the web: Searching release notes',
      fallbackTool: 'Searched the web Node.js 24',
      kind: 'tool',
    });
  });

  it('renders the running headline as action label + keyword, never the raw args', () => {
    const state = getWorkflowStreamingHeadlineState([
      blk({
        id: '0',
        tools: [
          {
            apiName: 'Bash',
            arguments: JSON.stringify({
              command: 'set -a && source .env && set +a && npx tsx scripts/gross-margin/monthly.ts',
            }),
            id: 't1',
            identifier: 'claude-code',
          } as any,
        ],
      }),
    ]);

    // the plugin i18n namespace is not registered in the test harness, so the
    // label falls back to the apiName; the shape under test is label + keyword.
    expect(state.kind).toBe('tool');
    expect((state as any).fallbackTool).toMatch(/ npx tsx scripts\/gross-margin\/monthly\.ts$/);
    expect((state as any).fallbackTool).not.toContain('set -a');
  });

  it('renders a running undescribed shell command as what it does', () => {
    const state = getWorkflowStreamingHeadlineState([
      blk({
        id: '0',
        tools: [
          {
            apiName: 'Bash',
            arguments: JSON.stringify({ command: 'cd /repo && rg -n "TODO" src' }),
            id: 't1',
            identifier: 'claude-code',
          } as any,
        ],
      }),
    ]);

    // The plugin namespace is not loaded here, so the label resolves to its key.
    expect(state).toMatchObject({
      fallbackTool: 'builtins.shellCommand.search TODO in src',
      kind: 'tool',
    });
  });

  it('uses prose state when the trailing block is prose', () => {
    const state = getWorkflowStreamingHeadlineState([
      blk({
        id: '0',
        tools: [{ apiName: 'search', id: 't1' } as any],
      }),
      blk({
        id: '1',
        content: 'Now I will compare the release notes and summarize the migration changes.',
        reasoning: {
          content: '### Planning',
        } as any,
      }),
    ]);

    expect(state).toEqual({
      kind: 'prose',
      proseSource: 'Now I will compare the release notes and summarize the migration changes.',
    });
  });

  it('falls back to the previous usable block when trailing thinking has no heading', () => {
    const state = getWorkflowStreamingHeadlineState([
      blk({
        id: '0',
        tools: [
          {
            apiName: 'search',
            arguments: '{"query":"Node.js 24"}',
            result: {
              state: { workflowHeadline: { stepMessage: 'Searching release notes' } },
            },
          } as any,
        ],
      }),
      blk({
        id: '1',
        reasoning: {
          content: 'Thinking through the comparison strategy without a markdown heading.',
        } as any,
      }),
    ]);

    expect(state).toEqual({
      explicitStep: 'Searched the web: Searching release notes',
      fallbackTool: 'Searched the web Node.js 24',
      kind: 'tool',
    });
  });

  it('falls back to the previous usable block when trailing prose is too short', () => {
    const state = getWorkflowStreamingHeadlineState([
      blk({
        id: '0',
        reasoning: {
          content: '### Search release notes',
        } as any,
      }),
      blk({
        id: '1',
        content: 'ok',
      }),
    ]);

    expect(state).toEqual({
      kind: 'thinking',
      reasoningTitle: 'Search release notes',
    });
  });
});

describe('formatReasoningDuration', () => {
  it('formats sub-minute durations in seconds', () => {
    expect(formatReasoningDuration(49_000)).toBe('49s');
  });

  it('formats sub-hour durations in minutes and seconds', () => {
    expect(formatReasoningDuration(217_000)).toBe('3m 37s');
    expect(formatReasoningDuration(180_000)).toBe('3m');
  });

  it('rolls minutes up to hours past the hour mark', () => {
    // The row used to read "251m 49s" for this turn.
    expect(formatReasoningDuration(15_109_000)).toBe('4h 11m');
    expect(formatReasoningDuration(3_600_000)).toBe('1h');
    expect(formatReasoningDuration(3_660_000)).toBe('1h 1m');
    expect(formatReasoningDuration(3_599_000)).toBe('59m 59s');
  });
});

describe('areWorkflowToolsComplete', () => {
  it('treats an empty tool list as complete so tool-less workflows can settle', () => {
    expect(areWorkflowToolsComplete([])).toBe(true);
  });

  it('returns false when all tools are awaiting pending intervention', () => {
    expect(
      areWorkflowToolsComplete([
        { apiName: 'Bash', id: 't1', intervention: { status: 'pending' } } as any,
      ]),
    ).toBe(false);
  });

  it('requires every non-pending tool to have a non-loading result', () => {
    expect(
      areWorkflowToolsComplete([
        { apiName: 'search', id: 't1', result: { content: 'ok' } } as any,
        { apiName: 'search', id: 't2', result: { content: LOADING_FLAT } } as any,
      ]),
    ).toBe(false);

    expect(
      areWorkflowToolsComplete([
        { apiName: 'search', id: 't1', result: { content: 'ok' } } as any,
        { apiName: 'search', id: 't2', result: { content: 'done' } } as any,
      ]),
    ).toBe(true);
  });
});
