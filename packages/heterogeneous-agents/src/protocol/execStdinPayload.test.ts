import { describe, expect, it } from 'vitest';

import { buildHeteroExecStdinPayload } from './execStdinPayload';
import { lobeHubCliGuideBlock } from './lobeHubCliGuide';

describe('buildHeteroExecStdinPayload', () => {
  it('returns a plain JSON string when no systemContext or images', () => {
    const payload = buildHeteroExecStdinPayload({ prompt: 'hello' });
    expect(payload).toBe(JSON.stringify('hello'));
    expect(JSON.parse(payload)).toBe('hello');
  });

  it('orders systemContext, prompt, then images', () => {
    const payload = buildHeteroExecStdinPayload({
      imageList: [{ id: 'file-1', url: 'https://x/a.png' }, { url: 'https://x/b.jpg' }],
      prompt: 'compare these',
      systemContext: 'ctx',
    });
    expect(JSON.parse(payload)).toEqual([
      { text: 'ctx', type: 'text' },
      { text: 'compare these', type: 'text' },
      { source: { id: 'file-1', type: 'url', url: 'https://x/a.png' }, type: 'image' },
      { source: { type: 'url', url: 'https://x/b.jpg' }, type: 'image' },
    ]);
  });

  it('reserves recovery history for the resume fallback prompt', () => {
    const payload = buildHeteroExecStdinPayload({
      imageList: [{ id: 'file-1', url: 'https://x/a.png' }],
      prompt: 'continue',
      resumeFallbackSystemContext:
        'workspace rules\n\n<previous_conversation>history</previous_conversation>',
      systemContext: 'workspace rules',
    });
    const parsed = JSON.parse(payload);

    expect(parsed).toEqual({
      content: [
        { text: 'workspace rules', type: 'text' },
        { text: 'continue', type: 'text' },
        { source: { id: 'file-1', type: 'url', url: 'https://x/a.png' }, type: 'image' },
      ],
      resumeFallback: [
        {
          text: 'workspace rules\n\n<previous_conversation>history</previous_conversation>',
          type: 'text',
        },
        // The fallback exists because native resume failed: the CLI is about to
        // start a brand-new session that has never been told about `lh`.
        lobeHubCliGuideBlock,
        { text: 'continue', type: 'text' },
        { source: { id: 'file-1', type: 'url', url: 'https://x/a.png' }, type: 'image' },
      ],
    });
    // Older CLIs already unwrap `{ content: [...] }`, so they safely run the
    // history-free primary prompt and ignore the unknown fallback field.
    expect(parsed.content[0].text).not.toContain('<previous_conversation>');
  });

  it('introduces the LobeHub CLI when the run opens a new session', () => {
    const payload = buildHeteroExecStdinPayload({ isNewSession: true, prompt: 'hello' });

    expect(JSON.parse(payload)).toEqual([lobeHubCliGuideBlock, { text: 'hello', type: 'text' }]);
  });

  it('leaves the CLI introduction out of a resumed session', () => {
    const payload = buildHeteroExecStdinPayload({ isNewSession: false, prompt: 'hello' });

    // The first turn's copy is still in the CLI's native transcript — repeating
    // it every turn would stack duplicates for the life of the conversation.
    expect(payload).toBe(JSON.stringify('hello'));
  });

  it('treats an empty imageList like no images', () => {
    const payload = buildHeteroExecStdinPayload({ imageList: [], prompt: 'hello' });
    expect(payload).toBe(JSON.stringify('hello'));
  });

  it('runs referenced topics through the shared prompt engine', () => {
    const payload = buildHeteroExecStdinPayload({
      prompt: '<refer_topic name="Previous" id="topic-ref" />\nSummarize it',
    });

    expect(JSON.parse(payload)).toEqual([
      expect.objectContaining({ text: expect.stringContaining('`lh topic view <topic-id>`') }),
      {
        text: '<refer_topic name="Previous" id="topic-ref" />\nSummarize it',
        type: 'text',
      },
    ]);
  });

  it('carries the permission mode in the envelope older lh releases unwrap', () => {
    const payload = JSON.parse(
      buildHeteroExecStdinPayload({ permissionMode: 'plan', prompt: 'hello' }),
    );
    expect(payload).toEqual({
      content: [{ text: 'hello', type: 'text' }],
      permissionMode: 'plan',
    });
  });

  it('keeps the resume fallback beside the permission mode', () => {
    const payload = JSON.parse(
      buildHeteroExecStdinPayload({
        permissionMode: 'default',
        prompt: 'hello',
        resumeFallbackSystemContext: 'history',
      }),
    );
    expect(payload.permissionMode).toBe('default');
    expect(payload.resumeFallback).toEqual(
      expect.arrayContaining([expect.objectContaining({ text: 'hello', type: 'text' })]),
    );
  });

  it('carries the Codex Plan switch in the envelope older lh releases unwrap', () => {
    const payload = JSON.parse(
      buildHeteroExecStdinPayload({ collaborationMode: 'default', prompt: 'hello' }),
    );
    expect(payload).toEqual({
      collaborationMode: 'default',
      content: [{ text: 'hello', type: 'text' }],
    });
  });

  it('keeps the historical plain shape without a Plan switch', () => {
    expect(buildHeteroExecStdinPayload({ prompt: 'hello' })).toBe(JSON.stringify('hello'));
  });

  it('carries the appended system prompt beside the turn, never inside it', () => {
    const payload = JSON.parse(
      buildHeteroExecStdinPayload({ prompt: 'hello', systemPrompt: 'Answer in Chinese.' }),
    );
    expect(payload).toEqual({
      content: [{ text: 'hello', type: 'text' }],
      systemPrompt: 'Answer in Chinese.',
    });
  });

  it('carries caller tools and the builtin tool switch in the envelope', () => {
    const callerTools = [
      {
        description: 'Run one CAD step.',
        name: 'cad_step',
        parameters: { properties: { op: { type: 'string' } }, required: ['op'], type: 'object' },
      },
    ];
    expect(
      JSON.parse(
        buildHeteroExecStdinPayload({ builtinTools: 'none', callerTools, prompt: 'hello' }),
      ),
    ).toEqual({
      builtinTools: 'none',
      callerTools,
      content: [{ text: 'hello', type: 'text' }],
    });
  });

  it('keeps the historical plain shape with an empty caller tool list', () => {
    expect(JSON.parse(buildHeteroExecStdinPayload({ callerTools: [], prompt: 'hello' }))).toBe(
      'hello',
    );
  });

  it('carries the permission denial switch in the envelope', () => {
    expect(
      JSON.parse(buildHeteroExecStdinPayload({ denyToolPermissions: true, prompt: 'hello' })),
    ).toEqual({ content: [{ text: 'hello', type: 'text' }], denyToolPermissions: true });
  });

  it('gives no lh topic instructions to an agent without a shell', () => {
    const payload = JSON.parse(
      buildHeteroExecStdinPayload({
        builtinTools: 'none',
        isNewSession: false,
        prompt: 'see <refer_topic id="t1" />',
      }),
    );

    expect(JSON.stringify(payload.content)).not.toContain('lh topic view');
  });

  it('leaves out the lh guide when the agent has no shell to run lh with', () => {
    const payload = JSON.parse(
      buildHeteroExecStdinPayload({
        builtinTools: 'none',
        isNewSession: true,
        prompt: 'hello',
        resumeFallbackSystemContext: 'history',
      }),
    );

    expect(JSON.stringify(payload.content)).not.toContain('LobeHub CLI');
    expect(JSON.stringify(payload.resumeFallback)).not.toContain('LobeHub CLI');
  });

  it('leaves out every lh guide for a runtimePrompt none run that keeps its own tools', () => {
    const payload = JSON.parse(
      buildHeteroExecStdinPayload({
        isNewSession: true,
        prompt: 'see <refer_topic id="t1" />',
        resumeFallbackSystemContext: 'history',
        runtimePrompt: 'none',
      }),
    );

    expect(payload.runtimePrompt).toBe('none');
    expect(payload.builtinTools).toBeUndefined();
    expect(payload.content).toEqual([{ text: 'see <refer_topic id="t1" />', type: 'text' }]);
    expect(JSON.stringify(payload.resumeFallback)).not.toContain('LobeHub CLI');
    expect(JSON.stringify(payload.resumeFallback)).not.toContain('lh topic view');
  });

  it('keeps the lh guide and the historical shape without runtimePrompt none', () => {
    const payload = JSON.parse(buildHeteroExecStdinPayload({ isNewSession: true, prompt: 'hi' }));

    expect(payload).toEqual([lobeHubCliGuideBlock, { text: 'hi', type: 'text' }]);
  });
});
