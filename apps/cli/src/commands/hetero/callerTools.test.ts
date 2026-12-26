import { existsSync, readdirSync } from 'node:fs';

import { CallerToolBridge } from '@lobechat/heterogeneous-agents/builtinMcp';
import { describe, expect, it, vi } from 'vitest';

import {
  callerToolSpawnArgs,
  callerToolSpawnEnv,
  resolveBrainScratchCwd,
  resolveCallerToolResponse,
  supportsCallerTools,
} from './callerTools';

const callerTools = [{ name: 'cad_step' }];

describe('caller tool spawn settings', () => {
  it('leaves Claude Code only the caller tools when built-in tools are off, with no lh skill', () => {
    const toolsOff = ['--tools', '', '--strict-mcp-config', '--disable-slash-commands'];
    expect(callerToolSpawnArgs('claude-code', { builtinTools: 'none', callerTools })).toEqual(
      toolsOff,
    );
    expect(callerToolSpawnArgs('claude-code', { builtinTools: 'default', callerTools })).toEqual(
      [],
    );
    expect(callerToolSpawnArgs('claude-code', { builtinTools: 'none' })).toEqual(toolsOff);
    expect(callerToolSpawnArgs('claude-code', {})).toEqual([]);
  });

  it('lets a Claude Code tool call outlast the caller tool wait', () => {
    expect(
      Number(callerToolSpawnEnv('claude-code', { callerTools }).MCP_TOOL_TIMEOUT),
    ).toBeGreaterThan(30 * 60 * 1000);
    expect(callerToolSpawnEnv('claude-code', {})).toEqual({});
  });

  it('takes caller tools only on Claude Code, the one runtime it can hold to them', () => {
    expect(supportsCallerTools('claude-code', { callerTools })).toBe(true);
    expect(supportsCallerTools('claude-code', { handTools: 'local-system' })).toBe(true);
    expect(supportsCallerTools('qoder', { callerTools })).toBe(false);
    expect(supportsCallerTools('codex', { builtinTools: 'none' })).toBe(false);
    expect(supportsCallerTools('codex', { handTools: 'local-system' })).toBe(false);
    expect(supportsCallerTools('antigravity', { handTools: 'cloud-sandbox' })).toBe(false);
    expect(supportsCallerTools('codex', {})).toBe(true);
  });

  it('locks down Claude Code built-in tools and host settings for Brain-Hand mode', () => {
    expect(callerToolSpawnArgs('claude-code', { handTools: 'local-system' })).toEqual([
      '--tools',
      '',
      '--strict-mcp-config',
      '--disable-slash-commands',
      '--setting-sources',
      '',
    ]);
    expect(callerToolSpawnArgs('claude-code', { handTools: 'cloud-sandbox' })).toEqual([
      '--tools',
      '',
      '--strict-mcp-config',
      '--disable-slash-commands',
      '--setting-sources',
      '',
    ]);
    expect(callerToolSpawnArgs('codex', { handTools: 'local-system' })).toEqual([]);
    expect(
      Number(callerToolSpawnEnv('claude-code', { handTools: 'local-system' }).MCP_TOOL_TIMEOUT),
    ).toBeGreaterThanOrEqual(660_000);
  });

  it('creates a deterministic isolated empty scratch cwd per topic for Brain-Hand runs', () => {
    const dirA = resolveBrainScratchCwd('tpc_brain_test_1');
    const dirB = resolveBrainScratchCwd('tpc_brain_test_1');
    expect(dirA).toBe(dirB);
    expect(existsSync(dirA)).toBe(true);
    expect(readdirSync(dirA)).toEqual([]);
  });
});

describe('resolveCallerToolResponse', () => {
  const setup = () => {
    const bridge = new CallerToolBridge('op-1', { emit: () => {} });
    const call = bridge.pending({ arguments: {}, name: 'cad_step', toolCallId: 'call-1' });
    return { bridge, call };
  };

  it('hands the caller output and its images to the waiting call', async () => {
    const { bridge, call } = setup();
    const fetchImage = vi.fn(async () => ({
      arrayBuffer: async () => new TextEncoder().encode('png').buffer,
      headers: new Headers({ 'content-type': 'image/png' }),
      ok: true,
    }));

    await resolveCallerToolResponse(
      bridge,
      { images: [{ url: 'https://files/x.png' }], output: 'extruded', toolCallId: 'call-1' },
      fetchImage as never,
    );

    await expect(call).resolves.toEqual({
      images: [{ data: Buffer.from('png').toString('base64'), mimeType: 'image/png' }],
      output: 'extruded',
    });
  });

  it('keeps the output when an image cannot be downloaded', async () => {
    const { bridge, call } = setup();
    await resolveCallerToolResponse(
      bridge,
      { images: [{ url: 'https://files/x.png' }], output: 'extruded', toolCallId: 'call-1' },
      (async () => ({ ok: false, status: 403 })) as never,
    );
    const result = await call;
    expect(result.output).toContain('extruded');
    expect(result.output).toContain('could not be downloaded');
    expect(result.images).toEqual([]);
  });

  it('ignores the producer echo of a call it gave up on', async () => {
    const { bridge } = setup();
    await resolveCallerToolResponse(bridge, { cancelled: true, toolCallId: 'call-1' });
    expect(bridge.pendingCount).toBe(1);
  });
});
