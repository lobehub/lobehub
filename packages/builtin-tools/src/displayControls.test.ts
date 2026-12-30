import { describe, expect, it, vi } from 'vitest';

import { CodexRenderDisplayControls } from './codex/displayControls';
import {
  getBuiltinRenderDisplayControl,
  showsBuiltinStreamingWhilePending,
} from './displayControls';

vi.mock('@lobechat/builtin-tool-claude-code/client', () => ({
  ClaudeCodeIdentifier: 'claude-code',
  // Stand-in for the real resolver: only `Read` on an uploaded image expands.
  resolveClaudeCodeRenderDisplayControl: (apiName: string, pluginState?: any) =>
    apiName === 'Read' && pluginState?.images?.some((image: any) => !!image.url)
      ? 'expand'
      : undefined,
}));

describe('CodexRenderDisplayControls', () => {
  it('expands Codex image results so users see generated images immediately', () => {
    expect(getBuiltinRenderDisplayControl('codex', 'image_output')).toBe('expand');
  });

  it('collapses Codex command output by default', () => {
    expect(CodexRenderDisplayControls.command_execution).toBe('collapsed');
    expect(getBuiltinRenderDisplayControl('codex', 'command_execution')).toBe('collapsed');
  });
});

describe('getBuiltinRenderDisplayControl', () => {
  it('routes a package with a dynamic resolver through it, forwarding pluginState', () => {
    expect(
      getBuiltinRenderDisplayControl('claude-code', 'Read', {
        images: [{ mediaType: 'image/png', url: 'https://cdn/a.png' }],
      }),
    ).toBe('expand');
  });

  it('uses the Claude Code dynamic resolver for Qoder', () => {
    expect(
      getBuiltinRenderDisplayControl('qoder', 'Read', {
        images: [{ mediaType: 'image/png', url: 'https://cdn/a.png' }],
      }),
    ).toBe('expand');
  });

  it('leaves a non-image Read undecided, so the caller falls back to collapsed', () => {
    expect(getBuiltinRenderDisplayControl('claude-code', 'Read')).toBeUndefined();
    expect(getBuiltinRenderDisplayControl('claude-code', 'Read', {})).toBeUndefined();
  });

  it('opens the shared readFile card when either file-system host read an image', () => {
    const imageRead = {
      images: [{ mediaType: 'image/png', url: 'https://cdn/a.png' }],
      path: 'shots/g1.png',
    };

    expect(getBuiltinRenderDisplayControl('lobe-local-system', 'readFile', imageRead)).toBe(
      'expand',
    );
    expect(getBuiltinRenderDisplayControl('lobe-cloud-sandbox', 'readFile', imageRead)).toBe(
      'expand',
    );
  });

  it('opens the shared card for a legacy readLocalFile image read too', () => {
    const imageRead = {
      images: [{ mediaType: 'image/png', url: 'https://cdn/a.png' }],
      path: 'shots/g1.png',
    };

    expect(getBuiltinRenderDisplayControl('lobe-local-system', 'readLocalFile', imageRead)).toBe(
      'expand',
    );
    expect(getBuiltinRenderDisplayControl('lobe-cloud-sandbox', 'readLocalFile', imageRead)).toBe(
      'expand',
    );
  });

  it('leaves a text read on either file-system host undecided', () => {
    // Text is not the payload of the call, so the card must not auto-open on it.
    expect(
      getBuiltinRenderDisplayControl('lobe-local-system', 'readFile', { content: 'openai' }),
    ).toBeUndefined();
    expect(
      getBuiltinRenderDisplayControl('lobe-cloud-sandbox', 'readFile', { content: 'openai' }),
    ).toBeUndefined();
  });

  it('returns undefined without an identifier or apiName', () => {
    expect(getBuiltinRenderDisplayControl(undefined, 'Read')).toBeUndefined();
    expect(getBuiltinRenderDisplayControl('claude-code', undefined)).toBeUndefined();
  });
});

describe('showsBuiltinStreamingWhilePending', () => {
  const planArgs = JSON.stringify({ claudeCodePermission: { kind: 'exitPlan', plan: '# Plan' } });

  it('keeps a Claude Code plan approval in the conversation while the bar asks', () => {
    expect(showsBuiltinStreamingWhilePending('claude-code', 'askUserQuestion', planArgs)).toBe(
      true,
    );
    expect(showsBuiltinStreamingWhilePending('qoder', 'askUserQuestion', planArgs)).toBe(true);
  });

  it('leaves every other pending intervention to the bar alone', () => {
    const questionArgs = JSON.stringify({ questions: [{ question: 'Which?' }] });
    expect(showsBuiltinStreamingWhilePending('claude-code', 'askUserQuestion', questionArgs)).toBe(
      false,
    );
    expect(showsBuiltinStreamingWhilePending('lobe-agent', 'askUserQuestion', planArgs)).toBe(
      false,
    );
    expect(showsBuiltinStreamingWhilePending('claude-code', 'askUserQuestion')).toBe(false);
  });
});
