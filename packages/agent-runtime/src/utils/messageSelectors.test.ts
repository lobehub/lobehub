import type { UIChatMessage } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import {
  collectFromMessages,
  countTrailingTodoCalls,
  extractActivatedSkillsFromMessages,
  extractActivatedToolIdsFromMessages,
  extractTodosFromMessages,
  extractToolActivationsFromMessages,
  findInMessages,
  hasHistoricalToolInvocation,
  normalizeTodosState,
} from './messageSelectors';

const createMessage = (overrides: Partial<UIChatMessage> = {}): UIChatMessage =>
  ({
    content: '',
    createdAt: Date.now(),
    id: 'msg-1',
    role: 'assistant',
    updatedAt: Date.now(),
    ...overrides,
  }) as UIChatMessage;

const createToolMessage = (overrides: Partial<UIChatMessage> = {}): UIChatMessage =>
  createMessage({ role: 'tool', ...overrides });

describe('findInMessages', () => {
  it('should return undefined for empty messages', () => {
    const result = findInMessages([], () => 'found');
    expect(result).toBeUndefined();
  });

  it('should return first match scanning from newest', () => {
    const messages = [
      createMessage({ content: 'old', id: '1' }),
      createMessage({ content: 'new', id: '2' }),
    ];

    const result = findInMessages(messages, (msg) => {
      if (msg.content) return msg.content;
    });

    expect(result).toBe('new');
  });

  it('should filter by role', () => {
    const messages = [
      createMessage({ content: 'assistant-msg', role: 'assistant' } as any),
      createToolMessage({ content: 'tool-msg' }),
    ];

    const result = findInMessages(messages, (msg) => msg.content || undefined, { role: 'tool' });

    expect(result).toBe('tool-msg');
  });

  it('should skip messages where visitor returns undefined', () => {
    const messages = [
      createToolMessage({ id: '1', pluginState: undefined }),
      createToolMessage({ id: '2', pluginState: { value: 42 } }),
    ];

    const result = findInMessages(messages, (msg) => msg.pluginState?.value as number | undefined, {
      role: 'tool',
    });

    expect(result).toBe(42);
  });
});

describe('collectFromMessages', () => {
  it('should return empty array for no matches', () => {
    const result = collectFromMessages([], () => 'found');
    expect(result).toEqual([]);
  });

  it('should collect all matches in forward order', () => {
    const messages = [
      createToolMessage({ id: '1', pluginState: { v: 'a' } }),
      createToolMessage({ id: '2', pluginState: { v: 'b' } }),
      createToolMessage({ id: '3', pluginState: undefined }),
    ];

    const result = collectFromMessages(
      messages,
      (msg) => msg.pluginState?.v as string | undefined,
      { role: 'tool' },
    );

    expect(result).toEqual(['a', 'b']);
  });

  it('should filter by role', () => {
    const messages = [
      createMessage({ content: 'user', role: 'user' } as any),
      createToolMessage({ content: 'tool' }),
    ];

    const result = collectFromMessages(messages, (msg) => msg.content || undefined, {
      role: 'tool',
    });

    expect(result).toEqual(['tool']);
  });
});

describe('TODO state selectors', () => {
  const item = { status: 'processing' as const, text: 'Ship the fix' };

  it('normalizes canonical and legacy states, including empty clear tombstones', () => {
    expect(normalizeTodosState({ items: [item], updatedAt: 'canonical-time' }, 'fallback')).toEqual(
      {
        items: [item],
        updatedAt: 'canonical-time',
      },
    );
    expect(normalizeTodosState([item], 'fallback')).toEqual({
      items: [item],
      updatedAt: 'fallback',
    });
    expect(normalizeTodosState({ items: [] }, 'fallback')).toEqual({
      items: [],
      updatedAt: 'fallback',
    });
    expect(normalizeTodosState({ items: [item], updatedAt: 42 }, 'fallback')).toEqual({
      items: [item],
      updatedAt: 'fallback',
    });
    expect(normalizeTodosState([], 'fallback')).toEqual({ items: [], updatedAt: 'fallback' });
  });

  it('rejects alternate fields and malformed items', () => {
    expect(normalizeTodosState({ tasks: [item] }, 'fallback')).toBeUndefined();
    expect(normalizeTodosState({ todoList: [item] }, 'fallback')).toBeUndefined();
    expect(
      normalizeTodosState({ items: [{ status: 'unknown', text: 'bad' }] }, 'fallback'),
    ).toBeUndefined();
    expect(normalizeTodosState({ items: [{ status: 'todo' }] }, 'fallback')).toBeUndefined();
  });

  it('selects the newest valid exact pluginState.todos from any producer', () => {
    const messages = [
      createToolMessage({
        plugin: { identifier: 'producer-a' },
        pluginState: { todos: { items: [{ status: 'todo', text: 'old' }], updatedAt: 'old' } },
      } as any),
      createToolMessage({
        content: JSON.stringify({ todos: { items: [item] } }),
        plugin: { identifier: 'producer-b' },
        pluginState: { tasks: [item] },
      } as any),
      createToolMessage({
        plugin: { identifier: 'producer-c' },
        pluginState: { todos: { items: [{ status: 'completed', text: 'new' }], updatedAt: 'new' } },
      } as any),
      createToolMessage({
        plugin: { identifier: 'producer-d' },
        pluginState: { todos: { items: [{ status: 'invalid', text: 'skip' }] } },
      } as any),
    ];

    expect(extractTodosFromMessages(messages)).toEqual({
      items: [{ status: 'completed', text: 'new' }],
      updatedAt: 'new',
    });
  });

  it('extracts equivalent TODO state from flat, grouped, and compressed messages', () => {
    const todos = { items: [item], updatedAt: 'same' };
    const flat = createToolMessage({ pluginState: { todos } });
    const grouped = createMessage({
      children: [
        {
          id: 'assistant',
          tools: [{ id: 'call', result: { id: 'result', state: { todos } } }],
        },
      ],
      role: 'supervisor',
    } as any);
    const compressed = createMessage({
      compressedMessages: [grouped],
      role: 'compressedGroup',
    } as any);

    expect(extractTodosFromMessages([flat])).toEqual(todos);
    expect(extractTodosFromMessages([grouped])).toEqual(todos);
    expect(extractTodosFromMessages([compressed])).toEqual(todos);
  });

  it('does not read TODO-like values from arguments or content', () => {
    const message = createToolMessage({
      content: JSON.stringify({ todos: [item] }),
      plugin: { arguments: JSON.stringify({ todos: [item] }) },
      pluginState: { todoList: [item] },
    } as any);

    expect(extractTodosFromMessages([message])).toBeUndefined();
  });
});

describe('extractActivatedSkillsFromMessages', () => {
  it('should return undefined when no skill activations exist', () => {
    const messages = [
      createMessage({ content: 'hi', role: 'user' } as any),
      createToolMessage({ plugin: { apiName: 'execScript', identifier: 'builtin-skills' } } as any),
    ];

    expect(extractActivatedSkillsFromMessages(messages)).toBeUndefined();
  });

  it('should extract skills from direct activateSkill results', () => {
    const messages = [
      createToolMessage({
        plugin: { apiName: 'activateSkill', identifier: 'builtin-skills' },
        pluginState: { description: 'PDF tools', id: 'skl_1', name: 'pdf' },
      } as any),
    ];

    expect(extractActivatedSkillsFromMessages(messages)).toEqual([
      { description: 'PDF tools', id: 'skl_1', name: 'pdf' },
    ]);
  });

  it('should extract skills activated under the pre-rename lobe-skills identifier', () => {
    const messages = [
      createToolMessage({
        plugin: { apiName: 'activateSkill', identifier: 'lobe-skills' },
        pluginState: { id: 'skl_1', name: 'pdf' },
      } as any),
      createToolMessage({
        plugin: { apiName: 'activateSkill', identifier: 'builtin-skills' },
        pluginState: { id: 'skl_2', name: 'xlsx' },
      } as any),
    ];

    expect(extractActivatedSkillsFromMessages(messages)).toEqual([
      { id: 'skl_1', name: 'pdf' },
      { id: 'skl_2', name: 'xlsx' },
    ]);
  });

  it('should extract skills from activator activateSkill and activateTools results', () => {
    const messages = [
      createToolMessage({
        plugin: { apiName: 'activateSkill', identifier: 'lobe-activator' },
        pluginState: { id: 'skl_1', name: 'pdf' },
      } as any),
      createToolMessage({
        plugin: { apiName: 'activateTools', identifier: 'lobe-activator' },
        pluginState: {
          activatedSkills: [
            { description: 'sheets', id: 'skl_2', name: 'xlsx' },
            { id: 'missing-name-dropped' },
          ],
        },
      } as any),
    ];

    expect(extractActivatedSkillsFromMessages(messages)).toEqual([
      { description: undefined, id: 'skl_1', name: 'pdf' },
      { description: 'sheets', id: 'skl_2', name: 'xlsx' },
    ]);
  });

  it('should deduplicate by skill id with later activations winning', () => {
    const messages = [
      createToolMessage({
        plugin: { apiName: 'activateSkill', identifier: 'builtin-skills' },
        pluginState: { description: 'old', id: 'skl_1', name: 'pdf' },
      } as any),
      createToolMessage({
        plugin: { apiName: 'activateSkill', identifier: 'builtin-skills' },
        pluginState: { description: 'new', id: 'skl_1', name: 'pdf' },
      } as any),
    ];

    expect(extractActivatedSkillsFromMessages(messages)).toEqual([
      { description: 'new', id: 'skl_1', name: 'pdf' },
    ]);
  });

  // Exec paths pick the LAST entry as the most recent activation for the
  // script cwd, so a reactivation must move the skill to the end.
  it('should move a reactivated skill to the end of the activation order', () => {
    const activate = (id: string, name: string) =>
      createToolMessage({
        plugin: { apiName: 'activateSkill', identifier: 'builtin-skills' },
        pluginState: { id, name },
      } as any);

    const messages = [
      activate('skl_a', 'alpha'),
      activate('skl_b', 'beta'),
      activate('skl_a', 'alpha'),
    ];

    expect(extractActivatedSkillsFromMessages(messages)).toEqual([
      { description: undefined, id: 'skl_b', name: 'beta' },
      { description: undefined, id: 'skl_a', name: 'alpha' },
    ]);
  });

  // Filesystem (project/device) and builtin skill activations persist no DB
  // id — dropping them broke device-exec cwd resolution, which matches
  // activated skills against device.projectSkills by name.
  it('should keep activateSkill states without an id (filesystem/builtin skills)', () => {
    const messages = [
      createToolMessage({
        plugin: { apiName: 'activateSkill', identifier: 'builtin-skills' },
        pluginState: {
          hasResources: false,
          location: '/repo/.agents/skills/foo/SKILL.md',
          name: 'foo',
          source: 'project',
        },
      } as any),
      createToolMessage({
        plugin: { apiName: 'activateTools', identifier: 'lobe-activator' },
        pluginState: { activatedSkills: [{ description: 'builtin', name: 'bar' }] },
      } as any),
    ];

    expect(extractActivatedSkillsFromMessages(messages)).toEqual([
      { description: undefined, name: 'foo' },
      { description: 'builtin', name: 'bar' },
    ]);
  });

  it('should deduplicate id-less activations by name with later activations winning', () => {
    const messages = [
      createToolMessage({
        plugin: { apiName: 'activateSkill', identifier: 'builtin-skills' },
        pluginState: { name: 'foo', source: 'project' },
      } as any),
      createToolMessage({
        plugin: { apiName: 'activateSkill', identifier: 'builtin-skills' },
        pluginState: { description: 'reactivated', name: 'foo', source: 'project' },
      } as any),
    ];

    expect(extractActivatedSkillsFromMessages(messages)).toEqual([
      { description: 'reactivated', name: 'foo' },
    ]);
  });

  it('should ignore non-tool roles and other tool identifiers', () => {
    const messages = [
      createMessage({
        plugin: { apiName: 'activateSkill', identifier: 'builtin-skills' },
        pluginState: { id: 'skl_1', name: 'pdf' },
        role: 'assistant',
      } as any),
      createToolMessage({
        plugin: { apiName: 'activateSkill', identifier: 'lobe-web-browsing' },
        pluginState: { id: 'skl_2', name: 'web' },
      } as any),
    ];

    expect(extractActivatedSkillsFromMessages(messages)).toBeUndefined();
  });

  // The server runtime rehydrates state.messages from the DB at every step
  // (rehydrateStateMessagesFromDB), which runs conversation-flow parse():
  // completed turns are folded into assistantGroup virtual nodes where tool
  // rows live on children[].tools[] with pluginState as result.state.
  it('should extract skills folded into assistantGroup nodes (cross-turn rehydrated state)', () => {
    const messages = [
      createMessage({ content: 'activate xlsx', role: 'user' } as any),
      createMessage({
        children: [
          {
            content: '',
            id: 'msg-asst-1',
            tools: [
              {
                apiName: 'activateSkill',
                arguments: '{"name":"xlsx"}',
                id: 'call_1',
                identifier: 'builtin-skills',
                result: {
                  content: 'activated',
                  id: 'msg-tool-1',
                  state: { description: 'sheets', id: 'skl_1', name: 'xlsx' },
                },
              },
            ],
          },
          {
            content: 'done',
            id: 'msg-asst-2',
            tools: [
              {
                apiName: 'execScript',
                id: 'call_2',
                identifier: 'builtin-skills',
                result: { content: 'ok', id: 'msg-tool-2', state: { executionEnv: 'device' } },
              },
            ],
          },
        ],
        role: 'assistantGroup',
      } as any),
      createMessage({ content: 'run it again', role: 'user' } as any),
    ];

    expect(extractActivatedSkillsFromMessages(messages)).toEqual([
      { description: 'sheets', id: 'skl_1', name: 'xlsx' },
    ]);
  });

  it('should extract activateTools skills from assistantGroup nodes', () => {
    const messages = [
      createMessage({
        children: [
          {
            content: '',
            id: 'msg-asst-1',
            tools: [
              {
                apiName: 'activateTools',
                id: 'call_1',
                identifier: 'lobe-activator',
                result: {
                  content: 'activated',
                  id: 'msg-tool-1',
                  state: { activatedSkills: [{ id: 'skl_2', name: 'pdf' }] },
                },
              },
            ],
          },
        ],
        role: 'assistantGroup',
      } as any),
    ];

    expect(extractActivatedSkillsFromMessages(messages)).toEqual([
      { description: undefined, id: 'skl_2', name: 'pdf' },
    ]);
  });

  it('should recurse into compressedGroup compressedMessages', () => {
    const messages = [
      createMessage({
        compressedMessages: [
          createMessage({
            children: [
              {
                content: '',
                id: 'msg-asst-1',
                tools: [
                  {
                    apiName: 'activateSkill',
                    id: 'call_1',
                    identifier: 'builtin-skills',
                    result: {
                      content: 'ok',
                      id: 'msg-tool-1',
                      state: { id: 'skl_3', name: 'docx' },
                    },
                  },
                ],
              },
            ],
            role: 'assistantGroup',
          } as any),
        ],
        role: 'compressedGroup',
      } as any),
    ];

    expect(extractActivatedSkillsFromMessages(messages)).toEqual([
      { description: undefined, id: 'skl_3', name: 'docx' },
    ]);
  });

  it('should ignore assistantGroup tools without activation state or with other identifiers', () => {
    const messages = [
      createMessage({
        children: [
          {
            content: '',
            id: 'msg-asst-1',
            tools: [
              // Tool without a captured result (still pending)
              { apiName: 'activateSkill', id: 'call_1', identifier: 'builtin-skills' },
              // Non-skill identifier
              {
                apiName: 'activateSkill',
                id: 'call_2',
                identifier: 'lobe-web-browsing',
                result: { content: 'ok', id: 'msg-tool-2', state: { id: 'skl_9', name: 'web' } },
              },
            ],
          },
        ],
        role: 'assistantGroup',
      } as any),
    ];

    expect(extractActivatedSkillsFromMessages(messages)).toBeUndefined();
  });
});

describe('extractActivatedToolIdsFromMessages', () => {
  it('should accumulate and deduplicate tools from activator results', () => {
    const messages = [
      createToolMessage({
        plugin: { apiName: 'activateTools', identifier: 'lobe-activator' },
        tool_call_id: 'first',
        pluginState: {
          activatedTools: [{ identifier: 'lobe-task' }, { identifier: 'lobe-calendar' }],
        },
      } as any),
      createToolMessage({
        plugin: { apiName: 'activateTools', identifier: 'lobe-activator' },
        pluginState: { activatedTools: [{ identifier: 'lobe-task' }] },
      } as any),
    ];

    expect(extractToolActivationsFromMessages(messages)).toEqual([
      { id: 'lobe-task', afterToolCallId: 'first' },
      { id: 'lobe-calendar', afterToolCallId: 'first' },
    ]);
    expect(extractActivatedToolIdsFromMessages(messages)).toEqual(['lobe-task', 'lobe-calendar']);
  });

  it('restores a tool activated before its rename under the current id, once', () => {
    const activate = (identifier: string, toolCallId: string) =>
      createToolMessage({
        plugin: { apiName: 'activateTools', identifier: 'lobe-activator' },
        pluginState: { activatedTools: [{ identifier }] },
        tool_call_id: toolCallId,
      } as any);

    expect(
      extractToolActivationsFromMessages([
        activate('lobe-skill-store', 'first'),
        activate('builtin-skill-store', 'second'),
      ]),
    ).toEqual([{ afterToolCallId: 'first', id: 'builtin-skill-store' }]);
  });

  it('should restore tools folded into an assistantGroup', () => {
    const messages = [
      createMessage({
        children: [
          {
            content: '',
            id: 'msg-asst-1',
            tools: [
              {
                apiName: 'activateTools',
                id: 'call-1',
                identifier: 'lobe-activator',
                result: {
                  content: 'activated',
                  id: 'msg-tool-1',
                  state: { activatedTools: [{ identifier: 'lobe-task' }] },
                },
              },
            ],
          },
        ],
        role: 'assistantGroup',
      } as any),
    ];

    expect(extractToolActivationsFromMessages(messages)).toEqual([
      { id: 'lobe-task', afterToolCallId: 'call-1' },
    ]);
  });

  it('should ignore failed or unrelated tool results', () => {
    const messages = [
      createToolMessage({
        plugin: { apiName: 'activateTools', identifier: 'another-tool' },
        pluginState: { activatedTools: [{ identifier: 'lobe-task' }] },
      } as any),
      createToolMessage({
        plugin: { apiName: 'activateTools', identifier: 'lobe-activator' },
        pluginState: { notFound: ['lobe-task'] },
      } as any),
    ];

    expect(extractActivatedToolIdsFromMessages(messages)).toBeUndefined();
  });
});

describe('flat tool rows inside compressedGroup compressedMessages', () => {
  // The capped compression read path puts the state-bearing rows of members it
  // does not hydrate here as flat tool rows; released clients rely on this.
  it('restores activated tools, skills and todos from flat tool rows', () => {
    const todos = { items: [{ status: 'todo', text: 'old' }], updatedAt: 'old' };
    const messages = [
      createMessage({
        compressedMessages: [
          createToolMessage({
            plugin: { apiName: 'activateTools', identifier: 'lobe-activator' },
            pluginState: { activatedTools: [{ identifier: 'lobe-task' }] },
          } as any),
          createToolMessage({
            plugin: { apiName: 'activateSkill', identifier: 'builtin-skills' },
            pluginState: { id: 'skl_old', name: 'xlsx' },
          } as any),
          createToolMessage({ pluginState: { todos } }),
        ],
        role: 'compressedGroup',
      } as any),
    ];

    expect(extractActivatedToolIdsFromMessages(messages)).toEqual(['lobe-task']);
    expect(extractActivatedSkillsFromMessages(messages)).toEqual([
      { description: undefined, id: 'skl_old', name: 'xlsx' },
    ]);
    expect(extractTodosFromMessages(messages)).toEqual(todos);
  });
});

describe('hasHistoricalToolInvocation', () => {
  it('returns false when messages contain no matching tool invocations', () => {
    const messages = [
      createMessage({ content: 'hello', role: 'user' }),
      createToolMessage({
        plugin: { apiName: 'search', identifier: 'lobe-web-browsing' },
      } as any),
    ];

    expect(hasHistoricalToolInvocation(messages, 'builtin-skills')).toBe(false);
  });

  it('detects flat tool messages, assistant tools/tool_calls, assistantGroup children, and compressedGroup entries', () => {
    expect(
      hasHistoricalToolInvocation(
        [
          createToolMessage({
            plugin: { apiName: 'activateSkill', identifier: 'builtin-skills' },
          } as any),
        ],
        'builtin-skills',
      ),
    ).toBe(true);

    expect(
      hasHistoricalToolInvocation(
        [
          createMessage({
            role: 'assistant',
            tools: [{ apiName: 'execScript', id: 'tc-1', identifier: 'builtin-skills' }],
          } as any),
        ],
        'builtin-skills',
      ),
    ).toBe(true);

    expect(
      hasHistoricalToolInvocation(
        [
          createMessage({
            role: 'assistant',
            tool_calls: [{ function: { name: 'builtin-skills____runCommand' }, id: 'tc-2' }],
          } as any),
        ],
        'builtin-skills',
      ),
    ).toBe(true);

    expect(
      hasHistoricalToolInvocation(
        [
          createMessage({
            children: [
              { tools: [{ apiName: 'readReference', id: 'tc-3', identifier: 'builtin-skills' }] },
            ],
            role: 'assistantGroup',
          } as any),
        ],
        'builtin-skills',
      ),
    ).toBe(true);

    expect(
      hasHistoricalToolInvocation(
        [
          createMessage({
            compressedMessages: [
              createMessage({
                role: 'assistant',
                tools: [{ apiName: 'activateSkill', id: 'tc-4', identifier: 'builtin-skills' }],
              } as any),
            ],
            role: 'compressedGroup',
          } as any),
        ],
        'builtin-skills',
      ),
    ).toBe(true);
  });

  it('limits the match to the given API names', () => {
    const skillApis = new Set(['activateSkill', 'execScript', 'readReference']);
    const shellOnly = [
      createToolMessage({
        plugin: { apiName: 'runCommand', identifier: 'builtin-skills' },
      } as any),
      createMessage({
        role: 'assistant',
        tool_calls: [{ function: { name: 'builtin-skills____exportFile' }, id: 'tc-1' }],
        tools: [{ apiName: 'runCommand', id: 'tc-2', identifier: 'builtin-skills' }],
      } as any),
    ];

    expect(hasHistoricalToolInvocation(shellOnly, 'builtin-skills')).toBe(true);
    expect(hasHistoricalToolInvocation(shellOnly, 'builtin-skills', skillApis)).toBe(false);

    expect(
      hasHistoricalToolInvocation(
        [
          ...shellOnly,
          createMessage({
            role: 'assistant',
            tool_calls: [{ function: { name: 'builtin-skills____execScript' }, id: 'tc-3' }],
          } as any),
        ],
        'builtin-skills',
        skillApis,
      ),
    ).toBe(true);

    // A row that did not record its API cannot be ruled out.
    expect(
      hasHistoricalToolInvocation(
        [createToolMessage({ plugin: { identifier: 'builtin-skills' } } as any)],
        'builtin-skills',
        skillApis,
      ),
    ).toBe(true);
  });
});

describe('countTrailingTodoCalls', () => {
  const todoRow = (apiName: string) =>
    createMessage({
      plugin: { apiName, arguments: '{}', identifier: 'lobe-agent', type: 'builtin' },
      role: 'tool',
    } as Partial<UIChatMessage>);
  const otherRow = () =>
    createMessage({
      plugin: { apiName: 'readFile', arguments: '{}', identifier: 'local-system', type: 'builtin' },
      role: 'tool',
    } as Partial<UIChatMessage>);

  it('counts todo calls since the last other tool call, ignoring assistant text', () => {
    const messages = [
      createMessage({ role: 'user' }),
      todoRow('createTodos'),
      otherRow(),
      todoRow('updateTodos'),
      createMessage({ content: 'Sorry, I will stop managing the list now.' }),
      todoRow('clearTodos'),
      todoRow('createTodos'),
    ];

    expect(countTrailingTodoCalls(messages, new Set())).toBe(3);
  });

  it('resets at the latest user message', () => {
    expect(
      countTrailingTodoCalls([todoRow('createTodos'), createMessage({ role: 'user' })], new Set()),
    ).toBe(0);
  });

  it('counts todo calls folded into an assistant group', () => {
    const group = createMessage({
      children: [
        { tools: [{ apiName: 'readFile', identifier: 'local-system', result: { content: '' } }] },
        {
          tools: [
            { apiName: 'updateTodos', identifier: 'lobe-agent', result: { content: 'ok' } },
            { apiName: 'updateTodos', identifier: 'lobe-agent', result: { content: 'ok' } },
          ],
        },
      ],
      role: 'assistantGroup',
    } as unknown as Partial<UIChatMessage>);

    expect(countTrailingTodoCalls([createMessage({ role: 'user' }), group], new Set())).toBe(2);
  });

  it('skips the calls of the batch being executed, including approval placeholders', () => {
    // At batch execution the step's assistant is already persisted and folded
    // into its group; on an approval resume its calls even have placeholder
    // result rows, so only their ids tell them apart from history.
    const group = createMessage({
      children: [
        {
          tools: [
            {
              apiName: 'createTodos',
              id: 'call-old',
              identifier: 'lobe-agent',
              result: { content: 'ok' },
            },
          ],
        },
        {
          tools: [
            {
              apiName: 'createTodos',
              id: 'call-a',
              identifier: 'lobe-agent',
              result: { content: '' },
            },
            { apiName: 'clearTodos', id: 'call-b', identifier: 'lobe-agent' },
          ],
        },
      ],
      role: 'assistantGroup',
    } as unknown as Partial<UIChatMessage>);
    const placeholder = createMessage({
      plugin: {
        apiName: 'createTodos',
        arguments: '{}',
        identifier: 'lobe-agent',
        type: 'builtin',
      },
      role: 'tool',
      tool_call_id: 'call-a',
    } as Partial<UIChatMessage>);

    expect(
      countTrailingTodoCalls(
        [createMessage({ role: 'user' }), group, placeholder],
        new Set(['call-a', 'call-b']),
      ),
    ).toBe(1);
  });
});
