import type { RuntimeAdditionalContextFragment } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import { planHeteroCallerTools } from './callerTools';

const fragment = (
  tag: string,
  placement: RuntimeAdditionalContextFragment['placement'],
  text: string,
): RuntimeAdditionalContextFragment => ({
  content: { text, type: 'text' },
  placement,
  wrapper: { tag },
});
const tool = { name: 'cad_step', parameters: { type: 'object' } };

describe('planHeteroCallerTools', () => {
  it('turns built-in tools off by default once the caller brings tools', () => {
    expect(planHeteroCallerTools({ appendsSystemPrompt: true, callerTools: [tool] })).toMatchObject(
      { builtinTools: 'none', callerTools: [tool] },
    );
    expect(
      planHeteroCallerTools({
        appendsSystemPrompt: true,
        builtinTools: 'default',
        callerTools: [tool],
      }),
    ).toMatchObject({ builtinTools: 'default' });
  });

  it('changes nothing for a run without caller tools or contexts', () => {
    expect(planHeteroCallerTools({ appendsSystemPrompt: true, callerTools: [] })).toEqual({});
  });

  it('puts stable contexts in the system prompt and per-turn ones in the turn, for Claude Code', () => {
    const plan = planHeteroCallerTools({
      appendsSystemPrompt: true,
      callerContexts: [
        fragment('forge_system', 'stable_prefix', 'You model parts.'),
        fragment('canvas', 'virtual_tail', 'boards: 2'),
      ],
    });
    expect(plan.systemPromptContext).toBe('<forge_system>\nYou model parts.\n</forge_system>');
    expect(plan.turnContext).toBe('<canvas>\nboards: 2\n</canvas>');
  });

  it('puts every context in the turn for an agent whose system prompt cannot be appended', () => {
    const plan = planHeteroCallerTools({
      appendsSystemPrompt: false,
      callerContexts: [
        fragment('forge_system', 'stable_prefix', 'A'),
        fragment('canvas', 'virtual_tail', 'B'),
      ],
    });
    expect(plan.systemPromptContext).toBeUndefined();
    expect(plan.turnContext).toBe('<forge_system>\nA\n</forge_system>\n\n<canvas>\nB\n</canvas>');
  });

  it('reports a caller tool that would shadow a lobe_cc tool while those stay mounted', () => {
    const shadow = { name: 'ask_user_question' };
    expect(
      planHeteroCallerTools({
        appendsSystemPrompt: true,
        builtinTools: 'default',
        callerTools: [shadow],
      }).conflict,
    ).toContain('ask_user_question');
    expect(
      planHeteroCallerTools({ appendsSystemPrompt: true, callerTools: [shadow] }).conflict,
    ).toBeUndefined();
  });

  it('refuses two caller tools with the same name, which the MCP server cannot mount twice', () => {
    const plan = planHeteroCallerTools({
      appendsSystemPrompt: true,
      callerTools: [
        { name: 'draw', parameters: { type: 'object' } },
        { name: 'draw', parameters: { type: 'object' } },
      ] as any,
    });

    expect(plan.conflict).toBe('Caller tool names must be unique: draw');
  });
});
