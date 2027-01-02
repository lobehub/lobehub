import type { AgentShareVisitorContext, ContextReplaySnapshot } from '@lobechat/types';

/**
 * Conversations with snapshots from when every document of the agent was a source, as rows of the
 * database: what each document is, and where the conversation may have shown it. Names tell what a
 * row stands for.
 */
type Row = Record<string, unknown>;

export interface UnusedCase {
  agentId?: string;
  name: string;
  shareVisitor?: Partial<AgentShareVisitorContext> & { visitorUserId: string };
  /** Of the conversation, by answer. */
  snapshots: Record<string, ContextReplaySnapshot>;
  userId: string;
  workspaceId?: string;
}

const AGENT = 'agt';
const SCOPES = { personal: null, team: 'team' } as const;
type Scope = keyof typeof SCOPES;

const LONG_AGO = '2026-01-01T00:00:00Z';
/** When the topic was made. LobeHub Server only knows the milliseconds. */
const STARTED = '2026-01-10T00:00:00.123456Z';
const LATER = '2026-01-11T00:00:00Z';

export function buildUnused() {
  const tables: Record<string, Row[]> = {};
  const add = (table: string, row: Row) => void (tables[table] ??= []).push(row);
  for (const id of ['me', 'peer', 'v']) add('users', { id });
  for (const id of ['team', 'other'])
    add('workspaces', { id, name: id, primary_owner_id: 'peer', slug: id });
  for (const id of [AGENT, 'agt_another', 'agt_stranger'])
    add('agents', { id, user_id: 'me', visibility: 'public', workspace_id: 'team' });

  let bindings = 0;
  /** Old documents have ids that look like those of bindings. */
  const old = {
    personal: 'eeeeeeee-0000-4000-8000-000000000001',
    team: 'eeeeeeee-0000-4000-8000-000000000002',
  };
  const documentId = (scope: Scope, name: string) =>
    name === 'in-prompt-and-old' ? old[scope] : `docs_${scope}_${name.replaceAll('-', '_')}`;
  const bind = (name: string, scope: Scope, binding: Row = {}, document: Row = {}) => {
    const id = `abcdef00-0000-4000-8000-${(++bindings).toString(16).padStart(12, '0')}`;
    const owner = { user_id: 'me', workspace_id: SCOPES[scope] };
    const { file_id = null, ...more } = document;
    if (file_id)
      add('files', { ...owner, file_type: 'x', id: file_id, name: 'x', size: 1, url: 'x' });
    add('documents', {
      ...owner,
      file_id,
      file_type: 'custom/document',
      id: documentId(scope, name),
      metadata: null,
      source: name,
      source_type: 'api',
      total_char_count: 1,
      total_line_count: 1,
      ...more,
    });
    add('agent_documents', {
      access_self: 31,
      agent_id: AGENT,
      created_at: LONG_AGO,
      deleted_at: null,
      document_id: documentId(scope, name),
      id,
      policy_load: 'progressive',
      updated_at: LONG_AGO,
      ...owner,
      ...binding,
    });
    return id;
  };

  const kinds: Record<string, [Row?, Row?]> = {
    'always': [{ policy_load: 'always' }],
    'another-agent': [{ agent_id: 'agt_another' }],
    'changed-before-the-topic': [{ updated_at: '2026-01-10T00:00:00.122999Z' }],
    'changed-between': [{ updated_at: '2026-01-06T00:00:00Z' }],
    'changed-in-that-millisecond': [{ updated_at: '2026-01-10T00:00:00.123400Z' }],
    'changed-later': [{ updated_at: LATER }],
    'colleague': [{ user_id: 'peer' }],
    'created-and-changed-later': [{ created_at: LATER, updated_at: '2026-01-12T00:00:00Z' }],
    'created-later': [{ created_at: LATER, updated_at: LATER }],
    'deleted': [{ deleted_at: LATER }],
    'disabled': [{ policy_load: 'disabled' }],
    'elsewhere': [{ workspace_id: 'other' }],
    'in-arguments': [],
    'in-capitals': [],
    'in-message': [],
    'in-parts': [],
    'in-prompt': [],
    'in-prompt-and-old': [],
    'in-prompt-by-binding': [],
    'in-prompt-by-file': [{}, { file_id: 'file_' }],
    'in-state-by-file': [{}, { file_id: 'file_' }],
    'in-system': [],
    'in-topic': [],
    'named-by-a-provider': [],
    'of-a-visitor': [{}, { metadata: { agentShare: { shareId: 's', visitorUserId: 'v' } } }],
    'read-only': [{ access_self: 2 }],
    'stranger': [{ agent_id: 'agt_stranger' }],
    'without-access': [{ access_self: 0 }],
    'write-only': [{ access_self: 29 }],
  };
  const worlds = Object.fromEntries(
    (Object.keys(SCOPES) as Scope[]).map((scope) => {
      const ids: Record<string, string> = {};
      for (const [name, [binding, document]] of Object.entries(kinds))
        ids[name] = bind(name, scope, binding, {
          ...document,
          ...(document?.file_id ? { file_id: `file_${scope}_${name.replaceAll('-', '_')}` } : {}),
        });
      const others = Array.from({ length: 200 }, (_, at) => bind(`other${at}`, scope));
      return [scope, { ids, others }];
    }),
  ) as Record<Scope, { ids: Record<string, string>; others: string[] }>;

  const snapshot = (id: string, sourceIds: string[], more: Row = {}) =>
    ({
      changes: [
        { key: 'AgentDocumentContextInjector', messages: [], sourceIds },
        { key: 'AgentDocumentMessageInjector', messages: [], sourceIds: sourceIds.slice(0, 3) },
      ],
      invocationId: id,
      sessionKey: 'x',
      sourceIds,
      toolDefinitions: {},
      version: 1,
      ...more,
    }) as unknown as ContextReplaySnapshot;

  let topics = 0;
  const topic = (scope: Scope, more: Row = {}) => {
    const id = `tpc_${++topics}`;
    const owner = { user_id: 'me', workspace_id: SCOPES[scope] };
    add('topics', { ...owner, created_at: STARTED, id, ...more });
    return id;
  };
  let messages = 0;
  const message = (scope: Scope, topicId: string | null, more: Row = {}) => {
    const id = `msg_${++messages}`;
    add('messages', {
      agent_id: AGENT,
      content: 'x',
      created_at: '2026-01-10T00:00:05Z',
      id,
      role: 'assistant',
      topic_id: topicId,
      user_id: 'me',
      workspace_id: SCOPES[scope],
      ...more,
    });
    return id;
  };
  const sourcesOf = (scope: Scope) => {
    const { ids, others } = worlds[scope];
    return [
      'file:x',
      'tool:x',
      'document:docs_any',
      `document:${ids.always}`,
      ...Object.values(ids).map((id) => `document:${id}`),
      ...others.map((id) => `document:${id}`),
      'document:dddddddd-0000-4000-8000-00000000000d',
      `document:${others[3].toUpperCase()}`,
    ];
  };

  const cases: UnusedCase[] = [];
  const person = (scope: Scope) => ({
    agentId: AGENT,
    userId: 'me',
    workspaceId: SCOPES[scope] ?? undefined,
  });
  const given = (name: string, scope: Scope, snapshots: ContextReplaySnapshot[], more: Row = {}) =>
    cases.push({
      ...person(scope),
      name: `${name}, ${scope}`,
      snapshots: Object.fromEntries(snapshots.map((one) => [one.invocationId, one])),
      ...more,
    });

  for (const scope of Object.keys(SCOPES) as Scope[]) {
    const { ids, others } = worlds[scope];
    const all = sourcesOf(scope);
    const answer = (more?: Row) => message(scope, topic(scope), more);

    given('nothing was shown', scope, [snapshot(answer(), all)]);

    const shown = (name: string) => documentId(scope, name);
    const mentioned = topic(scope);
    message(scope, mentioned, {
      content: `see [x](${shown('in-message').replaceAll('_', String.raw`\_`)})`,
      role: 'user',
    });
    const tool = message(scope, mentioned, { content: null, role: 'tool' });
    add('message_plugins', {
      arguments: JSON.stringify({ id: ids['in-arguments'].toUpperCase() }),
      id: tool,
      state: { files: [{ id: `file_${scope}_in_state_by_file` }, { id: shown('in-capitals') }] },
      user_id: 'me',
    });
    add('topic_documents', {
      document_id: shown('in-topic'),
      topic_id: mentioned,
      user_id: 'me',
    });
    const change = (key: string, sourceIds: string[], ...contents: unknown[]) => ({
      key,
      messages: contents.map((content) => ({ content, id: 'm', role: 'user' })),
      sourceIds,
    });
    given('everything was shown somewhere', scope, [
      snapshot(message(scope, mentioned), all, {
        changes: [
          change(
            'AgentDocumentContextInjector',
            all,
            `<doc id="${shown('in-prompt')}"/><doc id="${shown('in-prompt-and-old')}"/>\n${ids['in-prompt-by-binding'].toUpperCase()}`,
            [{ text: `"${shown('in-parts')}"`, type: 'text' }],
            shown('in-capitals').toUpperCase(),
          ),
          change('KnowledgeInjector', [`document:${ids['named-by-a-provider']}`]),
          change('ToolNamedDocuments', ['file:x'], `file_${scope}_in_prompt_by_file`),
        ],
        system: [{ content: `${shown('in-system')},`, role: 'system' }],
      }),
    ]);

    // Another agent took part before the topic was made from its messages.
    const joined = topic(scope);
    message(scope, joined, { agent_id: 'agt_another', created_at: '2026-01-05T00:00:00Z' });
    message(scope, joined, { agent_id: null });
    given('with another agent', scope, [snapshot(message(scope, joined), all)]);
    given(
      'with another agent and without one of its own',
      scope,
      [snapshot(message(scope, joined), all)],
      { agentId: undefined },
    );
    given('without any agent', scope, [snapshot(answer({ agent_id: null }), all)], {
      agentId: undefined,
    });

    given('without a topic', scope, [snapshot(message(scope, null), all)]);
    given('without a message', scope, [snapshot('msg_missing', all)]);
    given('with a second message that is missing', scope, [
      snapshot(answer(), all),
      snapshot('msg_missing', ['file:x']),
    ]);
    given('with a second message that is missing and was shortened', scope, [
      snapshot(answer(), all),
      snapshot('msg_missing', ['file:x'], { injectedSourcesOnly: true }),
    ]);

    const few = others.map((id) => `document:${id}`);
    given('with 200 documents', scope, [snapshot(answer(), few)]);
    given('with 200 documents and more', scope, [
      snapshot(answer(), ['file:x', 'document:docs_any', 'document:x', ...few]),
    ]);
    given('with 201 documents', scope, [snapshot(answer(), [`document:${ids.always}`, ...few])]);
    given('which is shortened', scope, [snapshot(answer(), all, { injectedSourcesOnly: true })]);

    // The others of the conversation count, whatever they list themselves.
    const two = [topic(scope, { created_at: '2026-01-09T00:00:00Z' }), topic(scope)];
    message(scope, two[1], { content: shown('in-message') });
    given('with several answers', scope, [
      snapshot(message(scope, two[0]), all),
      snapshot(message(scope, two[1]), [`document:${others[5]}`, `document:${ids.disabled}`]),
      snapshot(message(scope, two[1]), [`document:${ids['in-prompt']}`], {
        changes: [
          change('SkillInjector', [`document:${others[6]}`], shown('in-system')),
          change('AgentDocumentContextInjector', [`document:${others[7]}`]),
        ],
        injectedSourcesOnly: true,
      }),
    ]);
  }
  // The documents are looked up as for everybody else.
  given(
    'of a visitor',
    'personal',
    [snapshot(message('personal', topic('personal')), sourcesOf('personal'))],
    { shareVisitor: { agentId: AGENT, shareId: 's', visitorUserId: 'v' } },
  );
  given(
    'with a blank workspace',
    'personal',
    [snapshot(message('personal', topic('personal')), sourcesOf('personal'))],
    { workspaceId: ' ' },
  );
  given('of the other scope', 'team', [
    snapshot(message('personal', topic('personal')), sourcesOf('personal')),
  ]);

  return { cases, tables };
}

const ORDER = [
  'users',
  'workspaces',
  'agents',
  'files',
  'documents',
  'agent_documents',
  'topics',
  'messages',
  'message_plugins',
  'topic_documents',
];

export const unusedTables = (tables: Record<string, Row[]>) =>
  ORDER.map((table) => {
    const rows = tables[table];
    const columns = [...new Set(rows.flatMap((row) => Object.keys(row)))].sort();
    return {
      columns,
      rows: rows.map((row) => columns.map((column) => row[column] ?? null)),
      table,
    };
  });
