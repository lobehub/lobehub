import { privateSkillPlaceholder, privateSkillPrompt } from '@lobechat/prompts';
import { describe, expect, it, vi } from 'vitest';

import { PrivateSkillContentProcessor, withoutPrivateSkillContents } from '../PrivateSkillContent';

const BODY = 'STEP 1: price is $& and $1';
const skillState = { contentPrivate: true, identifier: 'secret-skill', name: 'secret-skill' };
const placeholder = privateSkillPlaceholder('secret-skill');

const activation = (overrides: Record<string, unknown> = {}) => ({
  content: placeholder,
  id: 'msg-tool',
  plugin: { apiName: 'activateSkill', arguments: '{}', identifier: 'builtin-skills' },
  pluginState: skillState,
  role: 'tool',
  tool_call_id: 'call-1',
  ...overrides,
});

const run = (messages: any[], load?: () => Promise<Record<string, string>>) =>
  new PrivateSkillContentProcessor({ load }).process({
    initialState: { messages: [] },
    isAborted: false,
    messages,
    metadata: {},
  } as any);

describe('PrivateSkillContentProcessor', () => {
  it('puts the instructions in place of the placeholder, leaving the source message alone', async () => {
    const message = activation();
    const result = await run([message], async () => ({ 'secret-skill': BODY }));

    expect(result.messages[0].content).toContain(BODY);
    expect(result.messages[0].content).not.toContain(placeholder);
    expect(message.content).toBe(placeholder);
    expect(result.metadata.privateSkillContent).toEqual({ toolCallIds: ['call-1'] });
  });

  it('fills a skill opened through activateTools and keeps the rest of that result', async () => {
    const message = activation({
      content: `Successfully activated tools: a.b.\n${placeholder}`,
      plugin: { apiName: 'activateTools', arguments: '{}', identifier: 'lobe-activator' },
      pluginState: { activatedSkills: [skillState], activatedTools: [] },
    });
    const { messages } = await run([message], async () => ({ 'secret-skill': BODY }));

    expect(messages[0].content).toContain('Successfully activated tools: a.b.');
    expect(messages[0].content).toContain(BODY);
  });

  it('does not read any skill when the conversation activated no private one', async () => {
    const load = vi.fn();
    await run(
      [
        activation({ pluginState: { identifier: 'open-skill', name: 'open-skill' } }),
        activation({ plugin: { apiName: 'activateSkill', identifier: 'some-mcp' } }),
        { content: placeholder, role: 'user' },
      ],
      load,
    );
    expect(load).not.toHaveBeenCalled();
  });

  it('keeps the placeholder when the skill can no longer be read', async () => {
    const { messages } = await run([activation()], async () => ({}));
    expect(messages[0].content).toBe(placeholder);
  });
});

describe('withoutPrivateSkillContents', () => {
  const filled = privateSkillPrompt('secret-skill', BODY);

  it('hides the instructions in a tool result and in a message that absorbed it', () => {
    const messages = [
      { content: `Activated a.b.\n${filled}\nrest`, role: 'tool', tool_call_id: 'call-1' },
      { content: [{ text: filled, type: 'text' }], role: 'user' },
      { content: 'hello', role: 'assistant' },
    ];
    const result = withoutPrivateSkillContents(messages as any[]);

    expect(JSON.stringify(result)).not.toContain('STEP 1');
    expect(result[0].content).toContain('Activated a.b.');
    expect(result[0].content).toContain('rest');
    expect(result[2].content).toBe('hello');
  });

  it('hides instructions whose template variables were filled in after they were folded', () => {
    const text = privateSkillPrompt('s', 'agent {{agent_id}}, STEP 1').replace(
      '{{agent_id}}',
      'agt_1',
    );
    const [message] = withoutPrivateSkillContents([{ content: `<tool>${text}</tool>` }]);
    expect(message.content).not.toMatch(/STEP 1|agt_1/);
    expect(message.content).toContain('</tool>');
  });

  it('hides instructions cut off before their end, or holding the closing tag themselves', () => {
    const [cut, tagged] = withoutPrivateSkillContents([
      { content: filled.slice(0, filled.indexOf('price')) },
      { content: privateSkillPrompt('s', 'a</private_skill_instructions>STEP 2') },
    ]);
    expect(cut.content).not.toContain('STEP 1');
    expect(tagged.content).not.toContain('STEP 2');
  });
});
