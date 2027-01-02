/**
 * Everything that can decide whether a source of the context may still be read, as rows of the
 * database: who made it, where it lives, who sees it, whether it was deleted, and what the people
 * who ask may do. Names tell what a row stands for.
 */
type Row = Record<string, unknown>;

export interface Asker {
  /** Whose documents the conversation has. */
  agentId?: string;
  name: string;
  /** Who talks to a shared agent. The user is its creator then. */
  shareVisitor?: {
    /** The agent that is shared. */
    agentId: string;
    allowReadMemory?: boolean;
    shareId: string;
    visitorUserId: string;
  };
  topicId?: string;
  userId: string;
  workspaceId?: string;
}

const AGENT = 'agt';
const SCOPES = ['personal', 'team', 'other'] as const;
const OWNERS = ['me', 'peer'] as const;
/** What their role is in the workspace `team`. */
const MEMBERS: Record<string, string> = {
  admin: 'admin',
  curator: 'member',
  guest: 'guest',
  invoker: 'viewer',
  launcher: 'viewer',
  looker: 'guest',
  me: 'member',
  owner: 'owner',
  peer: 'member',
  reader: 'guest',
  removed: 'member',
  stale: 'viewer',
  viewer: 'viewer',
};
/** Who is no member, one of them with every permission of the deployment. */
const OUTSIDERS = ['outsider', 'operator'];

/** Grants of the whole deployment. */
const ROLES: Record<string, { codes: string[]; holders: string[] }> = {
  curates: {
    codes: [
      'agent:update:all',
      'agent:read:all',
      'ai_model:invoke:all',
      'document:read:all',
      'document:update:all',
      'knowledge_base:update:all',
    ],
    holders: ['curator', 'operator'],
  },
  invokes: { codes: ['ai_model:invoke:owner'], holders: ['invoker'] },
  launches: { codes: ['ai_model:invoke:all'], holders: ['launcher'] },
  looks: { codes: ['agent:read:all'], holders: ['looker'] },
  reads: { codes: ['agent:read:owner', 'document:read:all'], holders: ['reader'] },
};

export function buildSources() {
  const tables: Record<string, Row[]> = {};
  const sources: string[] = [];
  const named: string[] = [];
  const add = (table: string, row: Row) => void (tables[table] ??= []).push(row);
  const workspaceOf = (scope: string) => (scope === 'personal' ? null : scope);

  const people = [...new Set([...Object.keys(MEMBERS), ...OUTSIDERS])];
  for (const id of [...people, 'v', 'w']) add('users', { id });
  for (const id of ['team', 'other'])
    add('workspaces', {
      id,
      name: id,
      primary_owner_id: id === 'team' ? 'owner' : 'peer',
      slug: id,
    });
  for (const [user, role] of Object.entries(MEMBERS))
    add('workspace_members', {
      deleted_at: user === 'removed' ? '2026-01-01T00:00:00Z' : null,
      role,
      user_id: user,
      workspace_id: 'team',
    });
  add('workspace_members', { role: 'member', user_id: 'me', workspace_id: 'other' });
  // Somebody else is its primary owner, so this one only counts as an admin.
  add('users', { id: 'coowner' });
  add('workspace_members', { role: 'owner', user_id: 'coowner', workspace_id: 'other' });

  const codes = [...new Set(Object.values(ROLES).flatMap((role) => role.codes))];
  for (const code of codes)
    add('rbac_permissions', { category: 'c', code, id: code, is_active: true, name: code });
  const role = (name: string, active: boolean, granted: string[]) => {
    add('rbac_roles', { display_name: name, id: name, is_active: active, name });
    for (const permission_id of granted)
      add('rbac_role_permissions', { permission_id, role_id: name });
  };
  const hold = (user_id: string, role_id: string, more: Row = {}) =>
    add('rbac_user_roles', { role_id, user_id, ...more });
  for (const [name, { codes, holders }] of Object.entries(ROLES)) {
    role(name, true, codes);
    for (const user of holders)
      hold(user, name, { expires_at: user === 'reader' ? null : '2999-01-01T00:00:00Z' });
  }
  // None of these counts: a role that is off, one that ended, one of a workspace, and a
  // permission that is off.
  role('off', false, codes);
  const OFF = 'document:read:owner';
  add('rbac_permissions', { category: 'c', code: OFF, id: OFF, is_active: false, name: OFF });
  role('reads-nothing', true, [OFF]);
  hold('guest', 'reads-nothing');
  hold('stale', 'off');
  hold('stale', 'curates', { expires_at: '2026-01-01T00:00:00Z' });
  hold('stale', 'curates', { workspace_id: 'team' });

  /** Every owner, scope, visibility and state of the trash, and what each other person made. */
  const places = [
    ...OWNERS.flatMap((owner) =>
      SCOPES.flatMap((scope) =>
        ['public', 'private'].flatMap((visibility) =>
          [null, true].map((trashed) => ({ owner, scope, trashed, visibility })),
        ),
      ),
    ),
    { owner: 'me', scope: 'team', trashed: false, visibility: 'public' },
    ...OWNERS.map((owner) => ({ owner, scope: 'team', trashed: null, visibility: 'owner' })),
    ...people
      .filter((owner) => owner !== 'me' && owner !== 'peer')
      .flatMap((owner) =>
        ['public', 'private'].map((visibility) => ({
          owner,
          scope: 'team',
          trashed: null,
          visibility,
        })),
      ),
  ].map((place) => ({
    ...place,
    name: [
      place.owner,
      place.scope,
      place.visibility,
      place.trashed === null ? [] : place.trashed ? 'trashed' : 'restored',
    ]
      .flat()
      .join('-'),
    row: {
      is_deleted: place.trashed,
      user_id: place.owner,
      visibility: place.visibility,
      workspace_id: workspaceOf(place.scope),
    },
  }));
  const shared = { is_deleted: null, user_id: 'peer', visibility: 'public', workspace_id: 'team' };
  const mine = { ...shared, user_id: 'me' };
  const closed = { ...shared, visibility: 'private' };

  const permit = (type: string, id: string, level: string, more: Row = {}) =>
    add('resource_permissions', {
      access_level: level,
      resource_id: id,
      resource_type: type,
      user_id: null,
      workspace_id: 'team',
      ...more,
    });
  /** A public resource of a colleague under each rule that can be set for it. */
  const leveled = (type: string, prefix: string, make: (id: string, row: Row) => void) => {
    const names: string[] = [];
    const next = (name: string, row: Row = shared) => {
      const id = `${prefix}level-${name}`;
      names.push(id);
      make(id, row);
      return id;
    };
    for (const level of ['view', 'use', 'edit', 'unheard']) {
      permit(type, next(level), level);
      const granted = next(`unheard-granted-${level}`);
      permit(type, granted, 'unheard');
      permit(type, granted, level, { user_id: 'me' });
    }
    const granted = next('unheard-granted-colleague');
    permit(type, granted, 'unheard');
    permit(type, granted, 'edit', { user_id: 'peer' });
    const lowered = next('view-granted-use');
    permit(type, lowered, 'view');
    permit(type, lowered, 'use', { user_id: 'me' });
    const another = type === 'agent' ? 'document' : 'agent';
    permit(type, next('of-another-workspace'), 'unheard', { workspace_id: 'other' });
    permit(another, next('of-another-type'), 'unheard');
    // A grant only adds, and only for this resource in this workspace.
    const raised = next('edit-granted-unheard');
    permit(type, raised, 'unheard', { user_id: 'me' });
    permit(type, raised, 'edit');
    const foreign = next('unheard-granted-in-another-workspace');
    permit(type, foreign, 'unheard');
    permit(type, foreign, 'edit', { user_id: 'me', workspace_id: 'other' });
    const mistaken = next('unheard-granted-for-another-type');
    permit(type, mistaken, 'unheard');
    permit(another, mistaken, 'edit', { user_id: 'me' });
    permit(type, next('own', mine), 'unheard');
    permit(type, next('closed', closed), 'edit');
    return names;
  };

  for (const [type, prefix] of [
    ['agent', 'agt_'],
    ['document', 'docs_'],
    ['knowledgeBase', 'kb_'],
  ])
    permit(type, `${prefix}peer-other-public`, 'unheard', { workspace_id: 'other' });

  const file = (id: string, row: Row, metadata: unknown = null) => {
    add('files', { ...row, file_type: 'text/plain', id, metadata, name: id, size: 1, url: id });
    sources.push(`file:${id}`, `document:${id}`, `document-read:${id}`);
    named.push(id);
  };
  for (const { name, row } of places) file(`file_${name}`, row);
  /** What the visitor `v` of the share `s` made in the topic `t`, and what others did. */
  const shares = {
    'visitor': { agentShare: { shareId: 's', topicId: 't', visitorUserId: 'v' } },
    'visitor-elsewhere': { agentShare: { shareId: 's', topicId: 'u', visitorUserId: 'v' } },
    'visitor-nowhere': { agentShare: { shareId: 's', visitorUserId: 'v' } },
    'visitor-without-topic': { agentShare: { shareId: 's', topicId: '', visitorUserId: 'v' } },
    'of-another-share': { agentShare: { shareId: 'z', topicId: 't', visitorUserId: 'v' } },
    'of-another-visitor': { agentShare: { shareId: 's', topicId: 't', visitorUserId: 'w' } },
  };
  for (const [name, metadata] of Object.entries({
    empty: {},
    null: { agentShare: null },
    ...shares,
  }))
    for (const [scope, row] of Object.entries({
      personal: { ...mine, workspace_id: null },
      team: mine,
    }))
      file(`file_share-${name}-${scope}`, row, metadata);
  // The visitor of a shared agent sees nothing of it that is private to a colleague.
  for (const [name, row] of Object.entries({
    closed,
    foreign: { ...shared, workspace_id: 'other' },
    trashed: { ...mine, is_deleted: true },
  }))
    file(`file_share-visitor-${name}`, row, shares.visitor);

  // A file with the id of a document is not one.
  file('docs_of-a-file', mine);

  const project = (id: string, row: Row) => {
    add('projects', { ...row, id, name: id });
    sources.push(`project:${id}`);
  };
  const goal = (id: string, row: Row, projectId: string | null = null) => {
    add('goals', { ...row, id, project_id: projectId, title: id });
    sources.push(`goal:${id}`);
  };
  for (const [index, { name, row }] of places.entries()) {
    project(`prj_${name}`, row);
    goal(`goal_${name}`, row);
    goal(`goal_in-${name}`, mine, `prj_${name}`);
    goal(`goal_personal-in-${name}`, { ...mine, workspace_id: null }, `prj_${name}`);
    const { user_id, ...rest } = row;
    add('tasks', {
      ...rest,
      created_by_user_id: user_id,
      id: `task_${name}`,
      identifier: `T-${index}`,
      instruction: 'x',
      seq: index,
    });
    sources.push(`task:task_${name}`);
  }

  const library = (id: string, row: Row) => {
    add('knowledge_bases', { ...row, id, name: id });
    sources.push(`knowledgeBase:${id}`);
  };
  for (const { name, row } of places) library(`kb_${name}`, row);
  leveled('knowledgeBase', 'kb_', library);

  const group = (id: string, row: Row) => add('chat_groups', { ...row, id });
  const agent = (id: string, row: Row, virtual = false) => add('agents', { ...row, id, virtual });
  const topic = (name: string, row: Row = {}) => {
    add('topics', { ...shared, visibility: null, ...row, id: `tpc_${name}` });
    sources.push(`topic:tpc_${name}`);
    return `topic:tpc_${name}`;
  };
  agent(AGENT, mine);
  agent('agt_another', mine);
  for (const { name, row } of places) {
    topic(name, row);
    topic(`unset-${name}`, { ...row, visibility: null });
    agent(`agt_${name}`, row);
    topic(`agent-${name}`, { agent_id: `agt_${name}` });
    group(`cg_${name}`, row);
    topic(`group-${name}`, { group_id: `cg_${name}` });
  }
  for (const id of leveled('agent', 'agt_', agent)) topic(`agent-${id}`, { agent_id: id });
  for (const id of leveled('agentGroup', 'cg_', group)) topic(`group-${id}`, { group_id: id });
  // What the topic itself says comes before its agent.
  topic('public-of-closed-agent', { agent_id: 'agt_peer-team-private', visibility: 'public' });
  topic('own-of-closed-agent', {
    ...mine,
    agent_id: 'agt_peer-team-private',
    visibility: 'private',
  });
  topic('personal-of-closed-agent', {
    ...mine,
    agent_id: 'agt_peer-team-private',
    visibility: null,
    workspace_id: null,
  });
  topic('open-group-of-closed-agent', {
    agent_id: 'agt_peer-team-private',
    group_id: 'cg_peer-team-public',
  });
  topic('closed-group-of-open-agent', {
    agent_id: 'agt_peer-team-public',
    group_id: 'cg_peer-team-private',
  });
  topic('shown-to-owners-of-closed-agent', {
    agent_id: 'agt_peer-team-private',
    visibility: 'owner',
  });
  topic('of-a-visitor', { ...mine, sender_id: 'peer' });
  const sent = { ...mine, agent_id: AGENT, sender_id: 'v' };
  for (const [name, more] of Object.entries({
    '': {},
    '-closed': { user_id: 'peer', visibility: 'private' },
    '-of-another': { sender_id: 'w' },
    '-of-closed-agent': { agent_id: 'agt_peer-team-private' },
    '-personal': { workspace_id: null },
    '-trashed': { is_deleted: true },
    '-with-another-agent': { agent_id: 'agt_another' },
    '-with-nobody': { agent_id: null },
    '-without-visibility': { user_id: 'peer', visibility: null },
  }))
    topic(`visited${name}`, { ...sent, ...more });
  // Members of a group follow it as well, unless they also exist on their own.
  const member = (name: string, groupId: string, row: Row, virtual: boolean, scope = 'team') => {
    agent(`agt_${name}`, row, virtual);
    add('chat_groups_agents', {
      agent_id: `agt_${name}`,
      chat_group_id: groupId,
      user_id: 'peer',
      workspace_id: workspaceOf(scope),
    });
    topic(`agent-${name}`, { agent_id: `agt_${name}` });
  };
  member('of-open-group', 'cg_peer-team-public', shared, true);
  member('of-closed-group', 'cg_peer-team-private', shared, true);
  member('of-unheard-group', 'cg_level-unheard', shared, true);
  member('of-trashed-group', 'cg_peer-team-private-trashed', shared, true);
  member('of-foreign-group', 'cg_peer-other-private', shared, true);
  member('trashed-of-closed-group', 'cg_peer-team-private', { ...shared, is_deleted: true }, true);
  member(
    'restored-of-closed-group',
    'cg_peer-team-private',
    { ...shared, is_deleted: false },
    true,
  );
  member('of-two-groups', 'cg_peer-team-private', shared, true);
  add('chat_groups_agents', {
    agent_id: 'agt_of-two-groups',
    chat_group_id: 'cg_peer-team-public',
    user_id: 'peer',
    workspace_id: 'team',
  });
  member('on-its-own-of-closed-group', 'cg_peer-team-private', shared, false);
  member('linked-elsewhere', 'cg_peer-team-private', shared, true, 'other');
  // Topics from before they named their agent, whose session has one, several or none.
  for (const [name, agentId] of Object.entries({
    closed: 'agt_peer-team-private',
    foreign: 'agt_peer-other-private',
    level: 'agt_level-unheard',
    member: 'agt_of-closed-group',
    nobody: undefined,
    open: 'agt_peer-team-public',
    several: 'agt_peer-team-public',
    trashed: 'agt_peer-team-private-trashed',
  })) {
    add('sessions', { id: `ssn_${name}`, slug: name, user_id: 'peer', workspace_id: 'team' });
    if (agentId)
      add('agents_to_sessions', {
        agent_id: agentId,
        session_id: `ssn_${name}`,
        user_id: 'peer',
        workspace_id: 'team',
      });
    topic(`session-${name}`, { session_id: `ssn_${name}` });
    topic(`session-${name}-with-agent`, {
      agent_id: 'agt_peer-team-public',
      session_id: `ssn_${name}`,
    });
    topic(`session-${name}-public`, { session_id: `ssn_${name}`, visibility: 'public' });
  }
  add('agents_to_sessions', {
    agent_id: 'agt_peer-team-private',
    session_id: 'ssn_several',
    user_id: 'peer',
    workspace_id: 'team',
  });
  topic('session-with-group', { group_id: 'cg_peer-team-public', session_id: 'ssn_closed' });
  topic('personal-session', {
    ...mine,
    session_id: 'ssn_closed',
    visibility: null,
    workspace_id: null,
  });

  const document = (id: string, row: Row, more: Row = {}) => {
    add('documents', {
      ...row,
      file_id: null,
      file_type: 'custom/document',
      id,
      knowledge_base_id: null,
      metadata: null,
      source: id,
      source_type: 'api',
      total_char_count: 1,
      total_line_count: 1,
      ...more,
    });
    sources.push(`document:${id}`, `document-read:${id}`);
    named.push(id);
  };
  let bindings = 0;
  const bind = (documentId: string, { user_id, workspace_id }: Row, more: Row = {}) => {
    const id = `abcdef00-0000-4000-8000-${(++bindings).toString(16).padStart(12, '0')}`;
    add('agent_documents', {
      access_self: 31,
      agent_id: AGENT,
      deleted_at: null,
      document_id: documentId,
      id,
      updated_at: '2026-01-01T00:00:00Z',
      user_id,
      workspace_id,
      ...more,
    });
    sources.push(`document:${id}`, `document-read:${id}`);
    named.push(id);
    return id;
  };
  const deleted = { deleted_at: '2026-01-02T00:00:00Z' };
  // Nobody bound these to the agent.
  for (const { name, row } of places) document(`docs_${name}`, row);
  leveled('document', 'docs_', document);
  // Bound by each person in each scope, with and without the right to read.
  for (const owner of OWNERS)
    for (const scope of SCOPES)
      for (const access of [0, 29, 2, 31])
        for (const gone of [false, true]) {
          const row = { ...mine, user_id: owner, workspace_id: workspaceOf(scope) };
          const id = `docs_bound-${owner}-${scope}-${access}${gone ? '-deleted' : ''}`;
          document(id, row);
          bind(id, row, { access_self: access, ...(gone ? deleted : {}) });
        }
  // The state of the document behind a binding.
  for (const { name, row } of places) {
    document(`docs_behind-${name}`, row);
    bind(`docs_behind-${name}`, mine);
  }
  const states: Record<string, Row> = {
    'backed': { file_id: 'file_me-team-public' },
    'backed-too': { file_id: 'file_me-team-public' },
    'folder': { file_id: 'file_me-team-private', file_type: 'custom/folder' },
    'in-library': { knowledge_base_id: 'kb_me-team-public' },
    'in-library-by-file': { file_id: 'file_peer-team-public' },
    'share-empty': { metadata: {} },
    'share-null': { metadata: { agentShare: null } },
    'share-unfinished': {
      file_id: 'file_me-team-private',
      metadata: { agentShare: { shareId: 's' } },
    },
    ...Object.fromEntries(
      Object.entries(shares).map(([name, metadata]) => [
        `share-${name}`,
        { file_id: 'file_me-team-private', metadata },
      ]),
    ),
    'share-folder': { file_type: 'custom/folder', metadata: shares.visitor },
  };
  add('knowledge_base_files', {
    file_id: 'file_peer-team-public',
    knowledge_base_id: 'kb_me-team-public',
    user_id: 'me',
    workspace_id: 'team',
  });
  for (const [name, more] of Object.entries(states)) {
    document(`docs_${name}`, mine, more);
    document(`docs_${name}-bound`, mine, more);
    bind(`docs_${name}-bound`, mine);
    document(`docs_${name}-removed`, mine, more);
    bind(`docs_${name}-removed`, mine, deleted);
    document(`docs_${name}-paused`, mine, more);
    bind(`docs_${name}-paused`, mine, { access_self: 0 });
  }
  for (const [name, row] of Object.entries({ closed, personal: { ...mine, workspace_id: null } })) {
    document(`docs_share-visitor-${name}`, row, { metadata: shares.visitor });
    bind(`docs_share-visitor-${name}`, row);
  }
  document('docs_of-another-agent', mine, { file_id: 'file_me-team-private' });
  bind('docs_of-another-agent', mine, { agent_id: 'agt_another' });
  // Two people bound the same document to one agent: the later one decides.
  const later = { updated_at: '2026-02-01T00:00:00Z' };
  for (const [name, first, second] of [
    ['read-then-not', {}, { access_self: 0 }],
    ['not-then-read', { access_self: 0 }, {}],
    ['read-then-deleted', {}, deleted],
    ['deleted-then-read', deleted, {}],
    ['not-then-deleted', { access_self: 0 }, deleted],
    ['deleted-twice', deleted, deleted],
  ] as [string, Row, Row][]) {
    document(`docs_twice-${name}`, shared);
    bind(`docs_twice-${name}`, mine, first);
    bind(`docs_twice-${name}`, shared, { ...second, ...later });
  }
  // A colleague has the agent in the personal space too, with a document of the same file.
  const personal = { ...shared, workspace_id: null };
  document('docs_of-a-colleague', personal, { file_id: 'file_me-team-public' });
  bind('docs_of-a-colleague', personal);
  // Ids from before they had a prefix, and one that looks like a binding.
  for (const id of [
    'older',
    'older-bound',
    'older-removed',
    'cccccccc-0000-4000-8000-00000000000c',
  ])
    document(id, mine);
  bind('older-bound', mine);
  bind('older-removed', mine, deleted);
  bind('cccccccc-0000-4000-8000-00000000000c', mine);
  // A document and a file of one name are two things.
  document('file_me-team-private', shared);

  /** What a memory was taken from: whose it is, its state, and whether it is in the trash. */
  const parents: Record<string, Row> = {
    active: { state: 'active' },
    hypothesis: { state: 'hypothesis' },
    plain: {},
    rejected: { state: 'rejected' },
    restored: { is_deleted: false },
    superseded: { state: 'superseded' },
    trashed: { is_deleted: true },
  };
  for (const user_id of OWNERS)
    for (const [name, row] of Object.entries(parents))
      add('user_memories', {
        id: `mem_${user_id}-${name}`,
        is_deleted: null,
        last_accessed_at: '2026-01-01T00:00:00Z',
        state: null,
        user_id,
        ...row,
      });
  const parentIds = tables.user_memories.map(({ id }) => id as string);
  for (const type of ['activities', 'contexts', 'identities', 'preferences']) {
    const memory = (name: string, user_id: string, parent: string | null, more: Row = {}) => {
      const id = `${type}_${user_id}-${name}`;
      add(`user_memories_${type}`, {
        id,
        user_id,
        user_memory_id: parent,
        ...(type === 'activities' && { type: 'x' }),
        ...more,
      });
      sources.push(`memory:${type}:${id}`);
    };
    for (const user of OWNERS) {
      memory('alone', user, null);
      for (const parent of parentIds) memory(`of-${parent}`, user, parent);
      if (type !== 'contexts') continue;
      // From before a context had one parent.
      const [live, dead] = [`mem_${user}-plain`, `mem_${user}-trashed`];
      const list = (name: string, ids: unknown[], parent: string | null = null) =>
        memory(`list-${name}`, user, parent, { user_memory_ids: ids });
      list('empty', []);
      for (const parent of parentIds) list(`of-${parent}`, [parent]);
      list('one-live', [dead, live]);
      list('all-dead', [dead, `mem_${user}-rejected`, `mem_${user}-superseded`]);
      list('missing', ['mem_missing']);
      list('number', [1]);
      list('live-of-dead-parent', [live], dead);
      list('dead-of-live-parent', [dead], live);
      list('empty-of-dead-parent', [], dead);
    }
    sources.push(`memory:${type}:`, `memory:${type}:missing`, `memory:${type}:${type}:x`);
  }
  // An id of another type, and types nobody knows.
  sources.push('memory:contexts:activities_me-alone', 'memory:activities:contexts_me-alone');
  sources.push(
    ...['experiences', 'Activities', '', 'constructor', 'toString', '__proto__'].map(
      (type) => `memory:${type}:activities_me-alone`,
    ),
  );

  // Nobody else in the workspace has a persona of the default profile: theirs was deleted, or they
  // only have another one. Once it was named by the SHA-256 of its text.
  const hash = '0123456789abcdef'.repeat(4);
  const persona = (id: string, user_id: string, profile: string, more: Row = {}) => {
    add('user_memory_persona_documents', {
      id,
      persona: 'x',
      updated_at: '2026-01-01T00:00:00Z',
      profile,
      user_id,
      version: 1,
      ...more,
    });
    sources.push(`memory-persona:${id}`);
  };
  persona('persona_me', 'me', 'default');
  persona('persona_me-changed', 'me', 'changed', {
    updated_at: '2026-02-01T00:00:00Z',
    version: 7,
  });
  persona('persona_me-without-text', 'me', 'bare', { persona: null });
  persona('', 'me', 'empty');
  persona(`${hash}0`, 'me', 'long');
  persona('persona_peer', 'peer', 'work');
  persona(hash.replaceAll('0', 'f'), 'peer', 'named-like-a-text');
  persona('persona_outsider', 'outsider', 'default');
  sources.push(
    ...[
      hash,
      `${hash}\n`,
      `${hash}1`,
      hash.slice(1),
      hash.toUpperCase(),
      hash.replaceAll('0', 'g'),
      'PERSONA_ME',
      'persona_deleted',
    ].map((id) => `memory-persona:${id}`),
  );

  // Kinds that nobody knows.
  sources.push('video:x', 'Tool:x', ' tool:x', 'tool :x', ':x');

  const odd = [
    '',
    ' ',
    'missing',
    'docs_missing',
    'file_missing',
    'a:b',
    `it's "quoted" \\ {1,2} 中文\n`,
    'dddddddd-0000-4000-8000-00000000000d',
    'dddddddd-0000-4000-8000-00000000000',
    '{dddddddd-0000-4000-8000-00000000000d}',
    'FILE_ME-TEAM-PUBLIC',
    // No text of the database, but a model can write them as the id of what it reads.
    'zero\0',
    'half \uD83D',
  ];
  const capitals = tables.agent_documents.slice(0, 48).map(({ id }) => String(id).toUpperCase());
  for (const id of capitals) sources.push(`document:${id}`, `document-read:${id}`);
  named.push(...odd, ...capitals);
  for (const kind of [
    'document',
    'document-read',
    'file',
    'goal',
    'knowledgeBase',
    'project',
    'memory',
    'memory-persona',
    'skill',
    'task',
    'tool',
    'topic',
    'unverified-memory',
  ]) {
    sources.push(...odd.map((id) => `${kind}:${id}`));
    // Without a colon the last character ends the kind, and the id is all of it.
    sources.push(kind, `${kind}x`, `${kind}😀`, `${kind} `);
  }
  file('filez', mine);
  library('knowledgeBasez', mine);
  persona('memory-personaz', 'me', 'without-colon');
  sources.push('filez', 'knowledgeBasez', 'memory-personaz', 'documentz', '', '😀');
  sources.push(...sources.slice(0, 3));

  const askers: Asker[] = [
    { agentId: AGENT, name: 'in the personal space', userId: 'me' },
    { agentId: AGENT, name: 'in another workspace', userId: 'me', workspaceId: 'other' },
    {
      agentId: AGENT,
      name: 'an owner who is not the primary one',
      userId: 'coowner',
      workspaceId: 'other',
    },
    ...people.map((userId) => ({
      agentId: AGENT,
      name: `${userId} in the workspace`,
      userId,
      workspaceId: 'team',
    })),
    { name: 'without an agent', userId: 'me' },
    { name: 'without an agent in the workspace', userId: 'me', workspaceId: 'team' },
    { agentId: AGENT, name: 'without a user', userId: '' },
    { agentId: AGENT, name: 'without a user in the workspace', userId: '', workspaceId: 'team' },
    { agentId: AGENT, name: 'with an empty workspace', userId: 'me', workspaceId: '' },
    { agentId: AGENT, name: 'with a blank workspace', userId: 'me', workspaceId: ' \n' },
    {
      agentId: AGENT,
      name: 'with space around the workspace',
      userId: 'me',
      workspaceId: ' team ',
    },
  ];
  const visitor = { agentId: AGENT, allowReadMemory: true, shareId: 's', visitorUserId: 'v' };
  const visit = (name: string, more: Partial<Asker>, who: Partial<typeof visitor> = {}) =>
    askers.push({
      agentId: AGENT,
      name: `a visitor ${name}`,
      shareVisitor: { ...visitor, ...who },
      topicId: 't',
      userId: 'me',
      ...more,
    });
  const team = { workspaceId: 'team' };
  visit('in the personal space', {});
  visit('in the workspace', team);
  visit('who reads no memory', {}, { allowReadMemory: false });
  visit('who reads no memory in the workspace', team, { allowReadMemory: undefined });
  visit('in another topic', { ...team, topicId: 'u' });
  visit('without a topic', { ...team, topicId: undefined });
  visit('of another share', team, { shareId: 'z' });
  visit('who is somebody else', team, { visitorUserId: 'w' });
  visit('of another agent', { ...team, agentId: 'agt_another' });
  visit('of another shared agent', team, { agentId: 'agt_another' });
  visit('without an agent', { ...team, agentId: undefined });
  visit('of what a removed colleague shared', { ...team, userId: 'removed' });
  return { askers, named, sources, tables: inOrder(tables) };
}

/** Parents come first, and every row of a table has the same columns. */
const ORDER = [
  'users',
  'workspaces',
  'workspace_members',
  'rbac_permissions',
  'rbac_roles',
  'rbac_role_permissions',
  'rbac_user_roles',
  'resource_permissions',
  'files',
  'projects',
  'goals',
  'tasks',
  'knowledge_bases',
  'knowledge_base_files',
  'chat_groups',
  'agents',
  'chat_groups_agents',
  'sessions',
  'agents_to_sessions',
  'topics',
  'documents',
  'agent_documents',
  'user_memories',
  'user_memories_activities',
  'user_memories_contexts',
  'user_memories_identities',
  'user_memories_preferences',
  'user_memory_persona_documents',
];

const inOrder = (tables: Record<string, Row[]>) =>
  ORDER.map((table) => {
    const rows = tables[table];
    const columns = [...new Set(rows.flatMap((row) => Object.keys(row)))].sort();
    return {
      columns,
      rows: rows.map((row) => columns.map((column) => row[column] ?? null)),
      table,
    };
  });
