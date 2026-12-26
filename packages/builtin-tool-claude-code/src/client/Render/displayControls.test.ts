import { describe, expect, it } from 'vitest';

import { ClaudeCodeApiName } from '../../types';
import { isClaudeCodePlanApproval, resolveClaudeCodeRenderDisplayControl } from './displayControls';

const uploaded = { images: [{ mediaType: 'image/png', url: 'https://cdn/a.png' }] };

describe('resolveClaudeCodeRenderDisplayControl', () => {
  describe('Read', () => {
    it('expands once the result carries an uploaded image', () => {
      expect(resolveClaudeCodeRenderDisplayControl(ClaudeCodeApiName.Read, uploaded)).toBe(
        'expand',
      );
    });

    it('stays collapsed for source text, so a Read never dumps a file into the transcript', () => {
      expect(resolveClaudeCodeRenderDisplayControl(ClaudeCodeApiName.Read)).toBeUndefined();
      expect(resolveClaudeCodeRenderDisplayControl(ClaudeCodeApiName.Read, {})).toBeUndefined();
      expect(
        resolveClaudeCodeRenderDisplayControl(ClaudeCodeApiName.Read, { images: [] }),
      ).toBeUndefined();
    });

    it('stays collapsed when the image failed to upload (no url to render)', () => {
      // The pipeline drops a failed entry, but an entry with no `url` must not
      // expand an empty card — the `[Image: …]` placeholder is the fallback.
      expect(
        resolveClaudeCodeRenderDisplayControl(ClaudeCodeApiName.Read, {
          images: [{ mediaType: 'image/png' }],
        }),
      ).toBeUndefined();
    });
  });

  describe('in-app browser screenshot', () => {
    const screenshot = 'mcp__lobe_cc__browser_screenshot';

    it('expands once the capture has been uploaded, so the page is visible without unfolding', () => {
      expect(resolveClaudeCodeRenderDisplayControl(screenshot, uploaded)).toBe('expand');
    });

    it('stays collapsed while in flight or when the upload failed', () => {
      expect(resolveClaudeCodeRenderDisplayControl(screenshot)).toBeUndefined();
      expect(
        resolveClaudeCodeRenderDisplayControl(screenshot, { images: [{ mediaType: 'image/png' }] }),
      ).toBeUndefined();
    });

    it('leaves the other browser tools collapsed', () => {
      expect(
        resolveClaudeCodeRenderDisplayControl('mcp__lobe_cc__browser_navigate'),
      ).toBeUndefined();
      expect(
        resolveClaudeCodeRenderDisplayControl('mcp__lobe_cc__browser_snapshot', uploaded),
      ).toBeUndefined();
    });
  });

  describe('AskUserQuestion', () => {
    const planArgs = JSON.stringify({
      claudeCodePermission: { kind: 'exitPlan', plan: '# Plan' },
      questions: [],
    });

    it('expands a plan approval, so the plan stays in the conversation once answered', () => {
      expect(
        resolveClaudeCodeRenderDisplayControl(ClaudeCodeApiName.AskUserQuestion, {}, planArgs),
      ).toBe('expand');
      expect(isClaudeCodePlanApproval(ClaudeCodeApiName.AskUserQuestion, planArgs)).toBe(true);
    });

    it('leaves questions and tool permission requests at the default', () => {
      const permissionArgs = JSON.stringify({
        claudeCodePermission: { kind: 'tool', note: 'exitPlan' },
      });
      expect(
        resolveClaudeCodeRenderDisplayControl(ClaudeCodeApiName.AskUserQuestion),
      ).toBeUndefined();
      expect(
        resolveClaudeCodeRenderDisplayControl(
          ClaudeCodeApiName.AskUserQuestion,
          undefined,
          permissionArgs,
        ),
      ).toBeUndefined();
      expect(isClaudeCodePlanApproval(ClaudeCodeApiName.AskUserQuestion, '{"exitPlan"')).toBe(
        false,
      );
      expect(isClaudeCodePlanApproval(ClaudeCodeApiName.Bash, planArgs)).toBe(false);
    });
  });

  it('keeps the static map for every other api, regardless of pluginState', () => {
    expect(resolveClaudeCodeRenderDisplayControl(ClaudeCodeApiName.Edit)).toBe('collapsed');
    expect(resolveClaudeCodeRenderDisplayControl(ClaudeCodeApiName.TodoWrite)).toBe('expand');
    // A message to a subagent stays a one-line row instead of spilling its prompt.
    expect(resolveClaudeCodeRenderDisplayControl(ClaudeCodeApiName.SendMessage)).toBe('collapsed');
    // An unrelated api with images on its result must not be force-expanded.
    expect(resolveClaudeCodeRenderDisplayControl(ClaudeCodeApiName.Grep, uploaded)).toBeUndefined();
  });
});
