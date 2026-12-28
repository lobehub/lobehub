import { buildHeterogeneousPrompt, lobeHubCliGuide } from '@lobechat/heterogeneous-agents/protocol';
import { describe, expect, it, vi } from 'vitest';

import { buildHeterogeneousSpawnPlan } from './spawnPlan';
import type {
  HeterogeneousAgentBuildPlanHelpers,
  HeterogeneousAgentBuildPlanParams,
} from './types';

const stdinOnly = (stdin = '{"type":"user","message":{}}\n') =>
  vi.fn<HeterogeneousAgentBuildPlanHelpers['buildAgentInput']>(async () => ({ args: [], stdin }));

const buildParams = (
  overrides: Partial<HeterogeneousAgentBuildPlanParams> = {},
): HeterogeneousAgentBuildPlanParams => ({
  args: [],
  helpers: { buildAgentInput: stdinOnly() },
  promptInput: 'hi',
  ...overrides,
});

describe('buildHeterogeneousSpawnPlan', () => {
  describe('claude-code', () => {
    const plan = (overrides?: Partial<HeterogeneousAgentBuildPlanParams>) =>
      buildHeterogeneousSpawnPlan('claude-code', buildParams(overrides));

    it('keeps every run live, as `lh hetero exec` does: input stays open and each read message is replayed', async () => {
      const result = await plan();

      expect(result.args).toContain('--replay-user-messages');
      expect(result.liveInput).toBe(true);
    });

    it('allows every action without a mode, as before the lab', async () => {
      const { args } = await plan();
      expect(args[args.indexOf('--permission-mode') + 1]).toBe('bypassPermissions');
      expect(args).not.toContain('--permission-prompt-tool');
    });

    it('starts in the picked mode and lets the host answer prompts over stdio', async () => {
      const { args } = await plan({ permissionMode: 'plan' });
      expect(args[args.indexOf('--permission-mode') + 1]).toBe('plan');
      expect(args[args.indexOf('--permission-prompt-tool') + 1]).toBe('stdio');
      expect(args).toContain('--allow-dangerously-skip-permissions');
    });

    it('keeps a picked mode and fails closed when the card bridge is not up', async () => {
      const { args } = await plan({ permissionMode: 'default', permissionPrompts: false });
      expect(args[args.indexOf('--permission-mode') + 1]).toBe('default');
      expect(args).not.toContain('--permission-prompt-tool');
    });

    const planWithGuide = async (cliVersion?: string) => {
      const buildAgentInput = stdinOnly();
      const { args } = await plan({
        cliVersion,
        helpers: { buildAgentInput },
        promptInput: buildHeterogeneousPrompt({ isNewSession: true, prompt: 'fix the test' }),
      });
      return { args, sentBlocks: buildAgentInput.mock.calls[0][1] as Array<{ text: string }> };
    };

    it("loads the `lh` guide as a skill instead of sending it in the user's turn", async () => {
      const { args, sentBlocks } = await planWithGuide('2.1.301');

      expect(args).toContain('--plugin-dir');
      expect(sentBlocks).toEqual([{ text: 'fix the test', type: 'text' }]);
    });

    // Regression: a Claude Code without plugin skills rejects `--plugin-dir` and
    // never starts, so an old or undetected build keeps the in-message guide.
    it.each(['1.2.3', '2.0.19', undefined])(
      'keeps the guide in the prompt for Claude Code %s',
      async (cliVersion) => {
        const { args, sentBlocks } = await planWithGuide(cliVersion);

        expect(args).not.toContain('--plugin-dir');
        expect(sentBlocks.map((block) => block.text)).toEqual([lobeHubCliGuide, 'fix the test']);
      },
    );

    it('omits --mcp-config when mcpConfigPath is undefined', async () => {
      const { args } = await plan();
      expect(args).not.toContain('--mcp-config');
    });

    it('appends --mcp-config <path> when mcpConfigPath is provided', async () => {
      const { args } = await plan({ mcpConfigPath: '/tmp/lobe-cc-mcp-op-1.json' });
      const idx = args.indexOf('--mcp-config');
      expect(idx).toBeGreaterThan(-1);
      expect(args[idx + 1]).toBe('/tmp/lobe-cc-mcp-op-1.json');
    });

    it('still pins shared --disallowedTools alongside --mcp-config', async () => {
      // Even with our local MCP replacement available, CC's built-in stays
      // disabled. The other built-ins in CLAUDE_CODE_DISALLOWED_TOOLS stay
      // disabled through the same shared base args.
      const { args } = await plan({ mcpConfigPath: '/tmp/x.json' });
      const disallowedIdx = args.indexOf('--disallowedTools');
      expect(disallowedIdx).toBeGreaterThan(-1);
      expect(args[disallowedIdx + 1]).toBe(
        'AskUserQuestion,Monitor,ScheduleWakeup,CronCreate,CronDelete,CronList,RemoteTrigger,PushNotification,ReportFindings,SavePlugin,ListAgents',
      );
    });

    it('--mcp-config goes before --resume so user --args can still override the resume id', async () => {
      const { args } = await plan({ mcpConfigPath: '/tmp/x.json', resumeSessionId: 'cc-prev-1' });
      const mcpIdx = args.indexOf('--mcp-config');
      const resumeIdx = args.indexOf('--resume');
      expect(mcpIdx).toBeGreaterThan(-1);
      expect(resumeIdx).toBeGreaterThan(-1);
      expect(mcpIdx).toBeLessThan(resumeIdx);
      expect(args[resumeIdx + 1]).toBe('cc-prev-1');
    });
  });

  describe('amp', () => {
    it('uses AMP private headless stream-json flags and input plan', async () => {
      const buildAgentInput = stdinOnly('{"type":"user","message":{"content":[]}}\n');
      const plan = await buildHeterogeneousSpawnPlan(
        'amp',
        buildParams({ args: ['--mode', 'high'], helpers: { buildAgentInput } }),
      );

      expect(buildAgentInput).toHaveBeenCalledWith('amp', 'hi');
      expect(plan.stdinPayload).toContain('"type":"user"');
      expect(plan.args).toEqual([
        '--execute',
        '--stream-json-thinking',
        '--stream-json-input',
        '--visibility',
        'private',
        '--no-ide',
        '--no-notifications',
        '--no-archive-after-execute',
        '--mode',
        'high',
      ]);
    });

    it('uses AMP thread continuation syntax', async () => {
      const plan = await buildHeterogeneousSpawnPlan(
        'amp',
        buildParams({ resumeSessionId: 'T-existing-thread' }),
      );

      expect(plan.args.slice(0, 4)).toEqual([
        'threads',
        'continue',
        'T-existing-thread',
        '--execute',
      ]);
    });
  });

  it('builds a CodeBuddy stream-json plan with resume and optional MCP config', async () => {
    const buildAgentInput = stdinOnly();
    const plan = await buildHeterogeneousSpawnPlan(
      'codebuddy',
      buildParams({
        helpers: { buildAgentInput },
        mcpConfigPath: '/tmp/codebuddy-mcp.json',
        resumeSessionId: 'cb-session-1',
      }),
    );

    expect(buildAgentInput).toHaveBeenCalledWith('codebuddy', 'hi');
    expect(plan.stdinPayload?.endsWith('\n')).toBe(true);
    expect(plan.args).toContain('--include-partial-messages');
    expect(plan.args[plan.args.indexOf('--permission-mode') + 1]).toBe('bypassPermissions');
    expect(plan.args[plan.args.indexOf('--mcp-config') + 1]).toBe('/tmp/codebuddy-mcp.json');
    expect(plan.args[plan.args.indexOf('--resume') + 1]).toBe('cb-session-1');
  });

  it('builds exact fresh and resumed Kimi Code plans', async () => {
    const buildAgentInput = vi
      .fn<HeterogeneousAgentBuildPlanHelpers['buildAgentInput']>()
      .mockResolvedValue({ args: ['--prompt', 'secret'], stdin: '' });
    const base = buildParams({
      args: ['--model', 'kimi-for-coding'],
      helpers: { buildAgentInput },
      promptInput: 'secret',
    });

    await expect(buildHeterogeneousSpawnPlan('kimi-code', base)).resolves.toEqual({
      args: ['--output-format', 'stream-json', '--model', 'kimi-for-coding', '--prompt', 'secret'],
      stdinPayload: '',
    });
    await expect(
      buildHeterogeneousSpawnPlan('kimi-code', { ...base, resumeSessionId: 'session-1' }),
    ).resolves.toEqual({
      args: [
        '--output-format',
        'stream-json',
        '--session',
        'session-1',
        '--model',
        'kimi-for-coding',
        '--prompt',
        'secret',
      ],
      stdinPayload: '',
    });
    expect(buildAgentInput).toHaveBeenCalledWith('kimi-code', 'secret');
  });

  it('composes OpenCode base, resume, configured, and input args in order', async () => {
    const buildAgentInput = vi.fn<HeterogeneousAgentBuildPlanHelpers['buildAgentInput']>(
      async () => ({ args: ['--file', '/tmp/image.png'], stdin: 'raw prompt' }),
    );
    const plan = await buildHeterogeneousSpawnPlan(
      'opencode',
      buildParams({
        args: ['--model', 'provider/model'],
        helpers: { buildAgentInput },
        promptInput: 'raw prompt',
        resumeSessionId: 'session-exact',
      }),
    );

    expect(buildAgentInput).toHaveBeenCalledWith('opencode', 'raw prompt');
    expect(plan).toEqual({
      args: [
        'run',
        '--format',
        'json',
        '--thinking',
        '--auto',
        '--session',
        'session-exact',
        '--model',
        'provider/model',
        '--file',
        '/tmp/image.png',
      ],
      stdinPayload: 'raw prompt',
    });
  });

  it('composes Qoder protocol, MCP, resume, custom, and attachment args', async () => {
    const buildAgentInput = vi.fn<HeterogeneousAgentBuildPlanHelpers['buildAgentInput']>(
      async () => ({ args: ['--attachment', '/tmp/image.png'], stdin: '{"type":"user"}\n' }),
    );
    const plan = await buildHeterogeneousSpawnPlan(
      'qoder',
      buildParams({
        args: ['--verbose'],
        helpers: { buildAgentInput },
        mcpConfigPath: '/tmp/lobe-qoder-mcp.json',
        promptInput: 'raw prompt',
        resumeSessionId: 'qoder-session-1',
      }),
    );

    expect(buildAgentInput).toHaveBeenCalledWith('qoder', 'raw prompt');
    expect(plan).toEqual({
      args: [
        '-p',
        '--input-format',
        'stream-json',
        '--output-format',
        'stream-json',
        '--include-partial-messages',
        '--permission-mode',
        'bypass_permissions',
        '--resume',
        'qoder-session-1',
        '--mcp-config',
        '/tmp/lobe-qoder-mcp.json',
        '--verbose',
        '--attachment',
        '/tmp/image.png',
      ],
      stdinPayload: '{"type":"user"}\n',
    });
  });

  it.each(['antigravity', 'copilot', 'cursor', 'devin', 'droid', 'pi', 'trae'])(
    'rejects a one-shot spawn for %s, which runs over its session transport',
    async (agentType) => {
      await expect(buildHeterogeneousSpawnPlan(agentType, buildParams())).rejects.toThrow(
        `${agentType} runs over its session transport, not a one-shot CLI spawn`,
      );
    },
  );

  it('rejects an unknown agent type', async () => {
    await expect(buildHeterogeneousSpawnPlan('nope', buildParams())).rejects.toThrow(
      'Unknown heterogeneous agent type: nope',
    );
  });
});
