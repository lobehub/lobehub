/**
 * API Key Scopes
 *
 * A scope describes what a signed API key is allowed to do. The effective
 * permission of a request is always the intersection of the issuer's own
 * permissions (RBAC / workspace role) and the key's scopes — scopes can only
 * narrow, never widen.
 *
 * Storage semantics on `api_keys.scopes`:
 * - `NULL`  → full access (every key issued before scopes existed)
 * - `['*']` → full access, explicitly chosen at creation time
 * - list    → restricted key; each entry must be a member of `API_KEY_SCOPES`
 *
 * Scopes are immutable after creation (same as GitHub tokens): re-issue the
 * key to change its powers.
 */

export const API_KEY_FULL_ACCESS_SCOPE = '*';

/**
 * The selectable scope catalog. `model:invoke` is its own tier because it is
 * the one that burns money (chat/completions, image, video, music, asr).
 * On the public REST API, text / JSON / image / video generation, speech and
 * transcription spend credits under `generation:write` instead.
 *
 * Deliberately absent (a restricted key can never obtain them):
 * - `api_key:*` — keys must not mint keys (self-provisioning)
 * - `rbac:*`, member/role management — privilege escalation surface
 * - billing administration (spend / subscription / top-up / credits)
 */
export const API_KEY_SCOPES = [
  API_KEY_FULL_ACCESS_SCOPE,
  'agent:read',
  'agent:write',
  /**
   * Writing an agent account's *credential* — a password, token or signing key
   * that the account then authenticates with. Deliberately its own tier: an
   * agent account is an identity asset, so "may manage the agent's accounts"
   * must not imply "may install a secret into one". `agent:write` is still
   * required alongside it, so this can only ever narrow, never widen.
   */
  'agent:credential:write',
  /**
   * Moving an agent out of its scope — to another workspace, to the personal
   * space, or handing it to another member. Its own tier because it removes
   * the agent (and its conversations) from everyone who could reach it, which
   * "may edit the agent" must not imply. Like the credential tier it is
   * required alongside `agent:write`, so it only ever narrows.
   */
  'agent:transfer',
  'eval:read',
  'eval:write',
  'chat:read',
  'chat:write',
  'model:invoke',
  'model:read',
  'model:write',
  'file:read',
  'file:write',
  'knowledge:read',
  'knowledge:write',
  /**
   * Text, JSON (structured output), image and video generation, text-to-speech
   * and transcription on the public REST API (`/api/v1/text`, `/api/v1/objects`,
   * `/api/v1/images`, `/api/v1/videos`, `/api/v1/generations`, `/api/v1/audio`).
   * `generation:write` starts paid generations and deletes generated assets;
   * `generation:read` reads their status and results. Text / JSON generation and
   * speech also accept keys issued with `model:invoke`. The tRPC generation
   * namespaces keep requiring `model:invoke`.
   */
  'generation:read',
  'generation:write',
  /**
   * Projects on the public REST API (`/api/v1/projects`): the project itself,
   * its member agents, linked knowledge bases, works and completion review.
   * The tRPC `project` namespace keeps requiring `agent:*`.
   */
  'project:read',
  'project:write',
  /**
   * Widgets on the public REST API (`/api/v1/widgets`). `widget:write` covers
   * the widget and its drafts; running a script — a dry run, a manual run, a
   * refresh schedule — or publishing a version is `widget:publish`, its own
   * tier: those execute the script in the sandbox with the owner's connector
   * credentials, so editing a widget must not imply running it.
   */
  'widget:read',
  'widget:write',
  'widget:publish',
  /**
   * Dashboards on the public REST API (`/api/v1/dashboards`): boards and widget
   * layout. Reading a board shows the cards on it — each widget's latest output
   * — as the app does; editing or running those widgets stays `widget:*`.
   */
  'dashboard:read',
  'dashboard:write',
  /**
   * Publishing an HTML artifact to a public URL (`POST /api/v1/artifacts`).
   * Its own REST tier with no read twin: it puts content in front of anyone
   * with the link. The tRPC `market` namespace keeps its `agent:*` rule.
   */
  'artifact:publish',
  /**
   * Documents / Pages and topic notebooks on the public REST API
   * (`/api/v1/documents`, `/api/v1/notebooks`), including the pages that live
   * inside a knowledge base. It does not reach the knowledge-base resources
   * themselves (libraries, their files, chunks, retrieval) — those stay behind
   * `knowledge:*`. The tRPC document namespaces keep requiring `knowledge:*`.
   */
  'document:read',
  'document:write',
  'mcp:read',
  'mcp:write',
  /**
   * Calling an installed connector / MCP tool directly as the key's user
   * (`POST /api/v1/tools/call`). Its own tier: a tool call acts on a third-party
   * service with the user's stored credentials, so "may manage connectors" must
   * not imply "may run their tools". Approval-gated tools stay refused.
   */
  'tool:invoke',
  /**
   * OAuth applications on the public REST API (`/api/v1/oauth-apps`): list and
   * read them, and — with write — create, edit, enable/disable, delete and
   * rotate their client secret. Writes inside a workspace also need the
   * issuer's admin role. The tRPC `oauthApp` namespace stays blocked.
   */
  'oauth_app:read',
  'oauth_app:write',
  /**
   * The recycle bin on the public REST API (`/api/v1/trash`): list and count
   * deleted items, and — with write — restore, purge or empty them. Purging is
   * permanent and reaches every resource type, so it is its own domain rather
   * than riding on each resource's write scope. The tRPC `trash` namespace
   * stays blocked.
   */
  'trash:read',
  'trash:write',
  /**
   * Public share links (topics, pages, agents, artifacts). Turning one on puts
   * content in front of anyone holding the URL, so it is its own tier: a key
   * that may edit a topic must not by that alone be able to publish it.
   */
  'share:read',
  'share:write',
  'usage:read',
  'workspace:read',
  'workspace:write',
  'user:read',
  'user:write',
  /**
   * Agent runs over the public REST API (`/api/v1/runs`): reading a run's
   * status and event stream, and controlling it (cancel, steer, approve, tool
   * results). Starting or resuming one also needs `model:invoke`, so a key can
   * watch and steer runs without being able to spend.
   */
  'run:read',
  'run:write',
  /**
   * Remote devices and cloud sandboxes the issuer can reach: their list,
   * status and metrics, project files, and git state. Reading only.
   */
  'device:read',
  /**
   * Operating those devices and sandboxes: running commands, writing files,
   * changing git state, creating sandboxes. A key that holds it can do on the
   * machine whatever its owner could from a terminal, so it is an
   * {@link API_KEY_EXPLICIT_SCOPES explicit} scope — never implied by full
   * access, never held by a key issued before it existed.
   */
  'device:operate',
  /**
   * Agent bots over the public REST API (`/api/v1/bots`): reading the bots
   * wired to agents in the space (credentials always masked), and managing
   * them — create, update, delete, enable / disable, test the connection, and
   * send a message as the bot.
   */
  'bot:read',
  'bot:write',
] as const;

/**
 * Scopes the server grants on its own and an API key can never be issued with:
 * `isValidApiKeyScope` rejects them, so a restricted key still cannot reach
 * the namespaces they gate.
 *
 * - `acceptance:*` — the acceptance and verify surfaces
 * - `artboard:*` — project artboards (boards, flows, choices and their comments)
 * - `bot:message` — sending and reading through the user's connected bots
 * - `database:*` — the hosted databases of an agent and the user's data in them
 * - `device:exec` — minting the per-device ticket `lh device exec` opens a
 *   workspace device's remote shell with
 * - `device:wake` — starting one of the user's sleeping cloud devices
 * - `emoji:write` — the user's own custom emojis
 * - `trace:read` — reading agent run traces
 *
 * All of them are for a device run's caller token (`HETERO_CALLER_SCOPES`),
 * which also carries the issuable `device:read` to pick a device for a run.
 */
export const INTERNAL_API_KEY_SCOPES = [
  'acceptance:read',
  'acceptance:write',
  'artboard:read',
  'artboard:write',
  'bot:message',
  'database:read',
  'database:write',
  'device:exec',
  'device:wake',
  'emoji:write',
  'trace:read',
] as const;

export type ApiKeyScope =
  (typeof API_KEY_SCOPES)[number] | (typeof INTERNAL_API_KEY_SCOPES)[number];

/**
 * The scopes of a device run's `caller:act` token, which acts as the user who
 * started the run (`oidcAuth`). Limited to the work an agent does through `lh`
 * — tasks, documents, files, its agent's databases, acceptance, artboards, bot messages, custom
 * emojis, picking a device, waking a sleeping cloud device, running commands on
 * a workspace device the user may operate and reading traces —
 * so the run cannot reach the account's high-risk surfaces: workspace ownership
 * and lifecycle, billing, member and role management, API keys, OAuth apps and
 * account deletion all stay closed, as for any restricted key. Widen it per
 * namespace when an agent needs more.
 */
export const HETERO_CALLER_SCOPES: readonly ApiKeyScope[] = [
  'acceptance:write',
  'agent:write',
  'artboard:write',
  'bot:message',
  'chat:write',
  'database:write',
  'device:exec',
  'device:read',
  'device:wake',
  'emoji:write',
  'file:write',
  'knowledge:write',
  'model:invoke',
  'trace:read',
  'user:read',
  'workspace:read',
];

const API_KEY_SCOPE_SET: ReadonlySet<string> = new Set(API_KEY_SCOPES);

/**
 * Scopes a key only holds when they are listed on it by name. Full access
 * (`NULL` or `['*']`) does not imply them on the public REST API, so no key
 * issued before one was added gains it, and the creator has to tick it on
 * purpose. A full-access key that also holds one is stored as `['*', '<scope>']`.
 *
 * Every scope gate (`hasApiKeyScope` and the REST middlewares) consults this
 * list, so a scope added here is enforced even for full-access credentials.
 *
 * Boundary: the app's own tRPC surface is unchanged — `device` and
 * `sandboxStorage` stay blocked for restricted keys and reachable for
 * full-access ones, which is how `lh` signed in with a key drives devices.
 * Requiring the explicit scope there too is a separate decision.
 */
export const API_KEY_EXPLICIT_SCOPES = ['device:operate'] as const satisfies readonly ApiKeyScope[];

const API_KEY_EXPLICIT_SCOPE_SET: ReadonlySet<string> = new Set<string>(API_KEY_EXPLICIT_SCOPES);

export const isExplicitApiKeyScope = (scope: string): boolean =>
  API_KEY_EXPLICIT_SCOPE_SET.has(scope);

/**
 * The scope list to store for a key: full access collapses to `['*']`, but
 * keeps the explicit scopes ticked beside it, since `*` does not carry them.
 */
export const normalizeApiKeyScopes = <T extends string>(
  scopes: T[] | null | undefined,
): T[] | null | undefined => {
  if (!scopes?.includes(API_KEY_FULL_ACCESS_SCOPE as T)) return scopes;

  return [
    API_KEY_FULL_ACCESS_SCOPE as T,
    ...scopes.filter((scope) => isExplicitApiKeyScope(scope)),
  ];
};

export const isValidApiKeyScope = (scope: string): scope is ApiKeyScope =>
  API_KEY_SCOPE_SET.has(scope);

/**
 * An agent inbox key: what a hosted External Agent (one that runs on its own platform, with no
 * machine of ours to run on) holds to take the runs queued for it and post their replies, as that
 * one agent. Its only scope is `agent-inbox:<agentId>`, which `isValidApiKeyScope` rejects, so it
 * is minted only by `agent.createInboxKey`. Both API key entry points accept it on the agent
 * inbox endpoints alone (`/api/v1/agent/inbox`); tRPC refuses it outright.
 */
export const AGENT_INBOX_SCOPE_PREFIX = 'agent-inbox:';

export const agentInboxScope = (agentId: string) => `${AGENT_INBOX_SCOPE_PREFIX}${agentId}`;

/** The agent an inbox key speaks for, or `undefined` for every other key. */
export const resolveAgentInboxAgentId = (scopes?: string[] | null): string | undefined => {
  const scope = scopes?.find((s) => s.startsWith(AGENT_INBOX_SCOPE_PREFIX));
  return scope ? scope.slice(AGENT_INBOX_SCOPE_PREFIX.length) || undefined : undefined;
};

/**
 * The explicit scopes in `requested` that the issuing API key does not hold
 * itself. A key — even a full-access one — must not mint or widen a key past
 * those: full access never carried them, so handing one out would be an
 * escalation. `issuerScopes` is the calling key's own list.
 */
export const explicitScopesBeyondIssuer = (
  requested: readonly string[] | null | undefined,
  issuerScopes: readonly string[] | null | undefined,
): string[] =>
  (requested ?? []).filter(
    (scope) => isExplicitApiKeyScope(scope) && !issuerScopes?.includes(scope),
  );

/**
 * `NULL` (legacy key) and `['*']` both mean full access.
 */
export const isFullAccessApiKey = (scopes?: string[] | null): boolean =>
  !scopes || scopes.includes(API_KEY_FULL_ACCESS_SCOPE);

/**
 * Does this scope list satisfy `required`? `x:write` implies `x:read` so a
 * write-capable key never has to double-select the read box. An explicit
 * scope is satisfied only by naming it — full access does not count.
 */
export const hasApiKeyScope = (
  scopes: string[] | null | undefined,
  required: ApiKeyScope,
): boolean => {
  if (isExplicitApiKeyScope(required)) return !!scopes?.includes(required);
  if (isFullAccessApiKey(scopes)) return true;
  if (scopes!.includes(required)) return true;

  if (required.endsWith(':read')) {
    const writeTwin = required.replace(/:read$/, ':write');
    return scopes!.includes(writeTwin);
  }

  return false;
};

// ---------------------------------------------------------------------------
// OpenAPI (Hono) projection: RBAC permission action → required scope
// ---------------------------------------------------------------------------

/**
 * RBAC resource (the part before `:` in a permission action) → scope domain.
 * `null` means the resource is never reachable with a restricted key.
 */
const PERMISSION_RESOURCE_TO_SCOPE_DOMAIN: Record<string, string | null> = {
  agent: 'agent',
  agent_label: 'agent',
  ai_model: 'model',
  ai_provider: 'model',
  api_key: null,
  document: 'knowledge',
  file: 'file',
  knowledge_base: 'knowledge',
  message: 'chat',
  rbac: null,
  session: 'chat',
  session_group: 'chat',
  topic: 'chat',
  topic_comment: 'chat',
  translation: 'chat',
  user: 'user',
  workspace: 'workspace',
  workspace_audit: 'workspace',
  workspace_member: 'workspace',
  workspace_role: null,
};

const READ_ACTIONS = new Set(['read']);

/**
 * Map an RBAC permission action to the API key scope required to use it.
 * Accepts both the bare action form (`agent:create`) and the scope-suffixed
 * permission code form (`agent:create:owner`).
 *
 * Returns:
 * - an `ApiKeyScope` — restricted keys holding it may proceed
 * - `null` — the action is off-limits to restricted keys (fail closed)
 */
export const requiredApiKeyScopeForPermission = (permission: string): ApiKeyScope | null => {
  const [resource, action] = permission.split(':');
  if (!resource || !action) return null;

  // the single money-burning action gets its own tier
  if (resource === 'ai_model' && action === 'invoke') return 'model:invoke';

  const domain = PERMISSION_RESOURCE_TO_SCOPE_DOMAIN[resource];
  if (!domain) return null;

  const suffix = READ_ACTIONS.has(action) ? 'read' : 'write';
  const scope = `${domain}:${suffix}`;

  return isValidApiKeyScope(scope) ? scope : null;
};

// ---------------------------------------------------------------------------
// tRPC lambda projection: router namespace → required scope
// ---------------------------------------------------------------------------

/**
 * Per-namespace rule for the tRPC lambda surface (also covers the tools
 * router, which shares `authedProcedure`).
 *
 * - `'open'`     → no scope required (bootstrap / public info)
 * - `'blocked'`  → restricted keys can never call it (full-access keys can)
 * - `{ read, write }` → scope for queries / mutations; `null` blocks that half
 * - `{ any }`    → same scope for queries and mutations
 */
export type TrpcNamespaceScopeRule =
  | 'open'
  | 'blocked'
  | { any: ApiKeyScope }
  | { read: ApiKeyScope | null; write: ApiKeyScope | null };

const rw = (read: ApiKeyScope | null, write: ApiKeyScope | null): TrpcNamespaceScopeRule => ({
  read,
  write,
});

/**
 * Every namespace mounted on the lambda (and tools) router MUST appear here —
 * the guard denies unknown namespaces, and a consistency test in
 * `apps/server` fails when a newly added router is left uncategorized.
 */
export const TRPC_NAMESPACE_API_KEY_RULES: Record<string, TrpcNamespaceScopeRule> = {
  // the card tool run for a client-executed Agent run: validates a card and reads component docs,
  // stores nothing, so it follows the Agent's own read/write scopes
  a2ui: rw('agent:read', 'agent:write'),
  accountDeletion: 'blocked',
  // `acceptance:*` is internal (`INTERNAL_API_KEY_SCOPES`), so restricted keys
  // stay out; a device run's caller token holds it
  acceptance: rw('acceptance:read', 'acceptance:write'),
  // the discussion on an acceptance follows the acceptance itself
  acceptanceComment: rw('acceptance:read', 'acceptance:write'),
  agent: rw('agent:read', 'agent:write'),
  // an agent's identity assets (mail / wallet / service). Reading and
  // managing accounts is ordinary agent read/write; installing a *credential*
  // is separated onto `agent:credential:write` via
  // `TRPC_PROCEDURE_EXTRA_SCOPES` below.
  agentAccount: rw('agent:read', 'agent:write'),
  // read-only status of the caller's agents: presence, queued replies, quota reset time
  agentAvailability: rw('agent:read', null),
  // bot channel wiring carries channel credentials
  agentBotProvider: 'blocked',
  // a bot's wake records: channel message previews and the owner's marks, read through the same
  // bot lookup as agentBotProvider
  agentBotWake: 'blocked',
  // `database:*` is internal, so restricted keys stay out: "may read agents" must not come to mean
  // the user's own data in an agent's databases
  agentDatabase: rw('database:read', 'database:write'),
  agentDocument: rw('knowledge:read', 'knowledge:write'),
  agentEval: 'blocked',
  agentEvalExternal: 'blocked',
  // the owner's inbox page lists the agent's inbox keys beside its queued runs; keys are
  // managed like `apiKey`, so restricted API keys must not read them (the agent itself uses
  // the REST inbox, `/api/v1/agent/inbox`)
  agentInbox: 'blocked',
  agentLabel: rw('agent:read', 'agent:write'),
  // what a window shows of a turn and does to it, client-side tools and their results included.
  // Only following a turn is granted, in TRPC_PROCEDURE_SCOPE_GRANTS; stopping, approving and
  // steering one go through `aiAgent` and `agentSteerQueue`, as for any other run
  goAgentRuntime: rw(null, null),
  agentNotify: rw('agent:read', 'agent:write'),
  agentQuota: rw('agent:read', null),
  // share management toggles a public entry point and monthly spend caps
  // charged to the owner; restricted API keys must not flip it (full-access
  // keys still can)
  agentShare: 'blocked',
  agentSignal: rw('agent:read', 'agent:write'),
  agentSkills: rw('agent:read', 'agent:write'),
  // An agent's own skills (registry), as the skills tool's browser path reads and writes them.
  agentSkillRegistry: rw('agent:read', 'agent:write'),
  agentSteerQueue: rw('agent:read', 'agent:write'),
  // a trace snapshot is the whole inside of a run — system role, injected user
  // memory, tool results — and `getSnapshotUrl` hands back a presigned URL that
  // needs no further auth, so a restricted key holding one would read past its
  // own scope. Same call as `llmGenerationTracing`.
  agentRunBoard: 'blocked',
  // `trace:read` is internal, so restricted keys stay blocked as above; a
  // device run's caller token reads its own user's traces
  agentTrace: rw('trace:read', null),
  aiAgent: rw('agent:read', 'agent:write'),
  aiChat: { any: 'model:invoke' },
  aiModel: rw('model:read', 'model:write'),
  aiProvider: rw('model:read', 'model:write'),
  // keys must not mint or manage keys
  apiKey: 'blocked',
  asr: { any: 'model:invoke' },
  // `auth.getScope` only reports which scope the presented credential runs
  // under, so any key — however narrow — can tell where its calls land
  auth: 'open',
  // `artboard:*` is internal, so restricted keys stay out; a device run's caller
  // token drives artboards through `lh artboard`, publishing included (the
  // router still requires a workspace member for it)
  artboard: rw('artboard:read', 'artboard:write'),
  artifactShare: rw('chat:read', null),
  // decrypts stored bot/messenger credentials and calls external channel APIs.
  // `bot:message` is internal, so restricted keys stay blocked
  botMessage: { any: 'bot:message' },
  brief: rw('chat:read', 'chat:write'),
  // publish opens a public site from stored files; no key-based client drives canvases
  canvas: 'blocked',
  changelog: 'open',
  // Sending wakes Agent runs on members' devices; no key-based client drives Channels yet.
  // Only `channel.emoji.*` is granted, in TRPC_PROCEDURE_SCOPE_GRANTS
  channel: rw(null, null),
  // the address book sends and accepts contact requests and grants access to shared Agents
  contact: 'blocked',
  chunk: rw('knowledge:read', 'knowledge:write'),
  comfyui: rw('model:read', 'model:write'),
  // Signs the user in to their own ChatGPT account and keeps that login
  codexHostedLogin: 'blocked',
  // third-party integrations hold external credentials
  composio: 'blocked',
  config: 'open',
  connector: 'blocked',
  // boards only lay out widgets; reads mirror `widget`, writes stay key-less
  // so a restricted key cannot reshape what a widget run is attached to
  dashboard: rw('agent:read', null),
  // device reads include other devices' files, git state and terminals, so
  // the namespace stays closed; only `device.listDevices`, `device.getLoads`,
  // `device.wakeManagedDevice`, `device.mintDeviceExecToken` and the exec
  // request pair are granted below
  device: rw(null, null),
  deviceMetric: 'blocked',
  document: rw('knowledge:read', 'knowledge:write'),
  documentComment: rw('knowledge:read', 'knowledge:write'),
  documentLike: rw('knowledge:read', 'knowledge:write'),
  // code environment definitions: the same agent domain as the project
  // environments they are bound to; what is built from them on the drive stays
  // behind `sandboxStorage`
  environment: rw('agent:read', 'agent:write'),
  expertise: rw('agent:read', 'agent:write'),
  // whole-account backup dump (settings incl. market tokens, providers, agents)
  exporter: 'blocked',
  // Personal sidebar shortcuts, like other per-user preferences.
  favorite: rw('user:read', 'user:write'),
  file: rw('file:read', 'file:write'),
  // reads and writes the same files as `file`, with an editor for their kind
  fileEditor: rw('file:read', 'file:write'),
  // a link share opens one file to anyone holding the link — the same authority
  // as the file itself
  fileShare: rw('file:read', 'file:write'),
  followUpAction: rw('chat:read', 'chat:write'),
  generation: { any: 'model:invoke' },
  generationBatch: { any: 'model:invoke' },
  generationTopic: { any: 'model:invoke' },
  goal: rw('agent:read', 'agent:write'),
  // a share link publishes the goal's wrap-up to anyone holding it; restricted
  // API keys must not flip it (full-access keys still can)
  goalShare: 'blocked',
  group: rw('agent:read', 'agent:write'),
  healthcheck: 'open',
  home: rw('chat:read', 'chat:write'),
  image: { any: 'model:invoke' },
  // whole-account backup import can overwrite credential-bearing settings,
  // provider/model config and agents
  importer: 'blocked',
  // Checks and deletion use stored connector credentials to call external MCP servers.
  inboundWebhook: 'blocked',
  klavis: 'blocked',
  knowledge: rw('knowledge:read', 'knowledge:write'),
  knowledgeBase: rw('knowledge:read', 'knowledge:write'),
  // Linear OAuth connections hold workspace tokens and are managed from Settings
  linear: 'blocked',
  // Public posts only; nothing of the user's.
  linkPreview: 'open',
  // live surface runs execute scripts in a sandbox, so restricted keys may read
  // surfaces and run snapshots but not mutate or trigger refreshes
  liveSurface: rw('agent:read', null),
  llmGenerationTracing: 'blocked',
  market: rw('agent:read', 'agent:write'),
  // tool execution inside a chat run
  mcp: { any: 'model:invoke' },
  // Resolving a human interaction can resume side effects under stored connector credentials.
  mcpElicitation: 'blocked',
  // recorded meetings: transcripts and minutes are conversation content
  meeting: rw('chat:read', 'chat:write'),
  message: rw('chat:read', 'chat:write'),
  // IM channel management carries channel credentials
  messenger: 'blocked',
  // numeric telemetry attached to a goal / agent / task / project — same
  // domain as the subjects that own it
  metric: rw('agent:read', 'agent:write'),
  // submits paid music generation tasks
  music: { any: 'model:invoke' },
  notebook: rw('knowledge:read', 'knowledge:write'),
  notification: rw('user:read', 'user:write'),
  oauthApp: 'blocked',
  oauthDeviceFlow: 'blocked',
  pageShare: rw('chat:read', 'chat:write'),
  plugin: rw('agent:read', 'agent:write'),
  project: rw('agent:read', 'agent:write'),
  projectReview: 'blocked',
  // project environments and working directories: same agent domain as `project`
  projectWorkingDirectory: rw('agent:read', 'agent:write'),
  pushToken: 'blocked',
  ragEval: 'blocked',
  recent: rw('chat:read', null),
  referral: 'blocked',
  resourcePermission: 'blocked',
  // Member-to-member ownership handover: accepting/declining is an interactive
  // human decision, not something a restricted key should automate.
  resourceTransferRequest: 'blocked',
  // Reads and DELETES files in the caller's persistent sandbox working
  // directory. No existing scope honestly describes that store: granting it
  // under `file:*` would let a key given knowledge-base write access delete
  // working files too, which is not what that grant means. Blocked until the
  // feature ships with a scope of its own (full-access keys still reach it).
  sandboxStorage: 'blocked',
  search: rw('chat:read', null),
  // source-control integration wiring (installations, linked identities,
  // tracked pull requests) is configured from Settings, not from keys
  scm: 'blocked',
  session: rw('chat:read', 'chat:write'),
  sessionGroup: rw('chat:read', 'chat:write'),
  share: rw('chat:read', 'chat:write'),
  // visitor-side chat endpoints execute under the CREATOR's identity/budget via
  // share authorization, not the caller's key scope; never reachable with a
  // restricted key
  shareChat: 'blocked',
  spend: 'blocked',
  storageOverage: 'blocked',
  subscription: 'blocked',
  task: rw('agent:read', 'agent:write'),
  taskLabel: rw('agent:read', 'agent:write'),
  taskTemplate: rw('agent:read', 'agent:write'),
  thread: rw('chat:read', 'chat:write'),
  topUp: 'blocked',
  topic: rw('chat:read', 'chat:write'),
  topicComment: rw('chat:read', 'chat:write'),
  // The recycle bin spans every content kind (chats, agents, files, tasks …) —
  // restore / purge is a destructive cross-cutting surface, so restricted keys
  // never reach it; only full-access keys can.
  trash: 'blocked',
  tts: { any: 'model:invoke' },
  upload: rw('file:read', 'file:write'),
  usage: rw('usage:read', null),
  user: rw('user:read', 'user:write'),
  userMemories: rw('user:read', 'user:write'),
  userMemory: rw('user:read', 'user:write'),
  // the user's own skill library — same scope as the agent skills it sits beside
  userSkill: rw('agent:read', 'agent:write'),
  // credential cards in a conversation: a run posts one with its own operation token
  // (`requestCredential`, outside this guard), and only the person's own browser or LobeHub app
  // session answers it, so no API key, and no run's `caller:act` token, ever reaches it
  vault: 'blocked',
  // an acceptance's verification runs and evidence
  verify: rw('acceptance:read', 'acceptance:write'),
  video: { any: 'model:invoke' },
  waitlist: 'blocked',
  webBrowsing: { any: 'model:invoke' },
  // widget runs execute user scripts in the sandbox with the owner's connector
  // credentials, so restricted keys may read widgets and runs but not change
  // or trigger them
  widget: rw('agent:read', null),
  work: rw('agent:read', 'agent:write'),
  workspace: rw('workspace:read', 'workspace:write'),
  workspaceAuditLog: rw('workspace:read', null),
  workspaceCredits: 'blocked',
  workspaceCreds: 'blocked',
  workspaceData: 'blocked',
  workspaceMember: rw('workspace:read', null),
  workspaceUsage: 'blocked',
  workspaceUserSettings: rw('workspace:read', 'workspace:write'),
};

/**
 * Procedure-level extra scope requirements, keyed by the full
 * `namespace.procedure` path. Applied ON TOP of the namespace rule — the key
 * must satisfy both. Use this when a procedure has a side effect its namespace
 * scope does not capture, e.g. a knowledge-write mutation that internally
 * invokes a model.
 */
/**
 * Boundary note: embedding calls (chunk semantic search / memory search /
 * re-embed) are deliberately NOT gated by `model:invoke`. They are
 * retrieval/indexing infrastructure owned by their domain scope, their
 * per-call cost is marginal, and file-upload pipelines trigger the same
 * embedding work outside this guard anyway. Whether embeddings deserve their
 * own scope (e.g. `model:embed`) is still an open product decision.
 */
const AGENT_RUN_SCOPES: ApiKeyScope[] = ['chat:write', 'model:invoke'];

export const TRPC_PROCEDURE_EXTRA_SCOPES: Record<string, ApiKeyScope[]> = {
  // agent-run execution paths schedule model runs and write chat/topic state,
  // so `agent:write` alone must not start them
  'aiAgent.execAgent': AGENT_RUN_SCOPES,
  'aiAgent.execAgents': AGENT_RUN_SCOPES,
  'aiAgent.execGroupAgent': AGENT_RUN_SCOPES,
  'aiAgent.execSubAgentTask': AGENT_RUN_SCOPES,
  // a desktop-local external agent run holds and settles a real run fee
  'aiAgent.beginLocalHeteroRunFee': AGENT_RUN_SCOPES,
  'aiAgent.finishLocalHeteroRunFee': AGENT_RUN_SCOPES,
  'aiAgent.heartbeatLocalHeteroRun': AGENT_RUN_SCOPES,
  'aiAgent.measureLocalHeteroRun': AGENT_RUN_SCOPES,
  'aiAgent.scheduleAgentRun': AGENT_RUN_SCOPES,
  'aiAgent.startExecution': AGENT_RUN_SCOPES,
  'aiAgent.submitWorktreeTurn': AGENT_RUN_SCOPES,
  'aiAgent.retryWorktreeTurn': AGENT_RUN_SCOPES,
  // a queued follow-up is a deferred composer send: the run that drains it
  // starts a model turn and writes the user message
  'agentSteerQueue.append': AGENT_RUN_SCOPES,
  'agentSteerQueue.remove': ['chat:write'],
  // returns the queued prompts and attachments, i.e. conversation content
  'agentSteerQueue.list': ['chat:read'],
  // what a turn puts out is conversation content too: its text, its tool calls and their results
  'goAgentRuntime.ticket': ['chat:read'],
  'goAgentRuntime.view': ['chat:read'],
  // thread/message state writes without starting a run
  'aiAgent.cancelWorktreeTurn': ['chat:write'],
  'aiAgent.createClientGroupAgentTaskThread': ['chat:write'],
  'aiAgent.createClientTaskThread': ['chat:write'],
  'aiAgent.interruptTask': ['chat:write'],
  'aiAgent.stopPendingApproval': ['chat:write'],
  'aiAgent.updateClientTaskThreadStatus': ['chat:write'],
  // intervention responses write messages and resume model execution
  'aiAgent.processHumanIntervention': AGENT_RUN_SCOPES,
  'aiAgent.submitHeteroIntervention': AGENT_RUN_SCOPES,
  // lists the caller's whole knowledge-base/file inventory, not agent config
  'agent.getKnowledgeBasesAndFiles': ['file:read', 'knowledge:read'],
  // installing or rotating an account credential is a write-only, high-risk act
  // with no read-back: `agent:write` alone ("may manage this agent's accounts")
  // must not be able to set a password/token on one.
  'agentAccount.setCredential': ['agent:credential:write'],
  // moving an agent (or a group with its member agents) to another workspace,
  // the personal space or another member takes it away from everyone who could
  // reach it — the same `agent:transfer` tier the REST transfer route requires
  'agent.transferAgent': ['agent:transfer'],
  'agent.transferAgents': ['agent:transfer'],
  'group.transferGroup': ['agent:transfer'],
  // notify's user/continue paths call `aiAgentService.execAgent` — another run entry
  'agentNotify.notify': AGENT_RUN_SCOPES,
  // signal triggers enqueue analyze-intent workflows whose judges call
  // `generateObject` (and may dispatch self-iteration runs)
  'agentSignal.emitSourceEvent': ['model:invoke'],
  'agentSignal.triggerSourceEvent': ['model:invoke'],
  // persists tool results into the topic's message history
  'aiChat.archiveToolResult': ['chat:write'],
  // creates user/assistant messages and topics alongside the model call
  'aiChat.sendMessageInServer': ['chat:write'],
  // connectivity test sends a real (1-token) chat request to the provider
  'aiProvider.checkProviderConnectivity': ['model:invoke'],
  // runs a ComfyUI image-generation workflow, not a config write
  'comfyui.createImage': ['model:invoke'],
  // extracts follow-up actions via `AiGenerationService.generateObject`
  'followUpAction.extract': ['model:invoke'],
  // asset cleanup/organization is file management, not model invocation —
  // a model-only key must not delete or reorganize generated assets
  'generation.deleteGeneration': ['file:write'],
  'generationBatch.deleteGenerationBatch': ['file:write'],
  'generationTopic.deleteTopic': ['file:write'],
  // sharing/visibility control is asset management, not generation
  'generationTopic.setTopicVisibility': ['file:write'],
  'generationTopic.updateTopic': ['file:write'],
  // fetches caller-supplied image data and uploads a cover file
  'generationTopic.updateTopicCover': ['file:write'],
  // Market tool-execution surface (mounted on the tools router): external
  // tool calls burn quota / cause side effects; file export writes files
  'market.callCloudMcpEndpoint': ['model:invoke'],
  'market.exportAndUploadFile': ['file:write'],
  // executes a server-side MCP tool call with caller-supplied endpoint/args —
  // a model-only key must not trigger arbitrary tool side effects
  'mcp.callTool': ['agent:write'],
  // prefills the convert-to-skill form via an LLM call
  // (`SystemAgentService.generateSkillMeta` → `modelRuntime.generateObject`)
  'agentDocument.generateSkillMeta': ['model:invoke'],
  // home sidebar procedures read/reorganize the agent inventory, not chat data
  'home.getSidebarAgentList': ['agent:read'],
  'home.searchAgents': ['agent:read'],
  'home.updateAgentSessionGroupId': ['agent:write'],
  // task orchestration starts `execAgent` runs (run/runReadySubtasks) or calls
  // `generateObject` judges (runReview) — same boundary as `aiAgent.*`
  'task.run': AGENT_RUN_SCOPES,
  'task.runReadySubtasks': AGENT_RUN_SCOPES,
  'task.runReview': ['model:invoke'],
  // deletes the whole settings row, including stored provider credentials —
  // same bar as the `updateSettings` keyVaults guard
  'user.resetSettings': ['model:write'],
  // onboarding understanding triggers enqueue generation workflows
  // (persona / task-recommendation `generateObject` steps run async via QStash)
  'user.retryOnboardingUnderstandingSource': ['model:invoke'],
  'user.reviseOnboardingUnderstanding': ['model:invoke'],
  'user.startOnboardingUnderstanding': ['model:invoke'],
  // schedules the full memory-extraction workflow (embeddings + per-layer
  // `generateObject`), unlike the accepted search/re-embed embedding tradeoff
  'userMemory.requestMemoryFromChatTopic': ['model:invoke'],
  // persists crawled pages as `documents` rows — a knowledge write
  'webBrowsing.upsertCrawledDocument': ['knowledge:write'],
};

/**
 * Single procedures opened to restricted keys inside a namespace half that is
 * otherwise closed to them (a `null` side of `rw`). The grant is the base scope
 * for that one path; the rest of the namespace half stays blocked. Keep entries
 * narrow and only for procedures that enforce their own authorization.
 */
export const TRPC_PROCEDURE_SCOPE_GRANTS: Record<string, ApiKeyScope> = {
  // the caller's own custom emojis, for `lh emoji`; `emoji:write` is internal,
  // so restricted keys stay blocked
  'channel.emoji.create': 'emoji:write',
  'channel.emoji.createBatch': 'emoji:write',
  'channel.emoji.createPack': 'emoji:write',
  'channel.emoji.favorites': 'emoji:write',
  'channel.emoji.packs': 'emoji:write',
  'channel.emoji.remove': 'emoji:write',
  'channel.emoji.resolve': 'emoji:write',
  'channel.emoji.save': 'emoji:write',
  // picking a device for `lh agent run --device`; `device:read` is internal,
  // so restricted keys stay blocked
  'device.listDevices': 'device:read',
  // the LOAD columns of the same `lh device list`: run counts and machine load only
  'device.getLoads': 'device:read',
  // `lh device wake`, so a run can start a sleeping cloud device before
  // `lh device exec`; the procedure still checks the user may operate it.
  // `device:wake` is internal, so restricted keys stay blocked
  'device.wakeManagedDevice': 'device:wake',
  // `lh device exec` / `lh agent exec` / `lh device bridge` on a workspace
  // device: the ticket the device gateway opens a remote shell with. The
  // procedure still checks the user may operate that device
  // (`assertDeviceOperable`: their own enrollment, a workspace owner, or a
  // public device for a non-viewer) and binds the ticket to the user, not to
  // the machine the run is on. `device:exec` is internal, so restricted keys
  // stay blocked
  'device.mintDeviceExecToken': 'device:exec',
  // when the ticket is refused for want of a grant, `lh device exec` asks the
  // device's managers for one and waits on it; both procedures act only on the
  // caller's own request
  'device.getDeviceExecRequest': 'device:exec',
  'device.requestDeviceExec': 'device:exec',
  // `lh agent run` following a turn of the Go engine, as `aiAgent.getOperationStreamHistory` lets
  // it follow any other run: the same content, behind the same check that the caller may see the
  // run, and `chat:read` on top (TRPC_PROCEDURE_EXTRA_SCOPES). The ticket opens the output of that one run and is not accepted by this server
  'goAgentRuntime.ticket': 'agent:read',
  'goAgentRuntime.view': 'agent:read',
  // a member's workspace title and responsibilities — the procedure still
  // requires self or Admin, while invite / remove / role changes stay closed
  'workspaceMember.updateProfile': 'workspace:write',
};

/**
 * Nested sub-surfaces denied to restricted keys regardless of the parent
 * namespace rule. The namespace table only sees the first path segment, so
 * sensitive subrouters mounted inside an otherwise-scoped namespace must be
 * blocked here by path prefix.
 */
export const TRPC_BLOCKED_PATH_PREFIXES: string[] = [
  // both return an unrestricted user JWT that passes `oidcAuth` as
  // non-API-key auth and would bypass the scope guard entirely
  'aiAgent.issueGatewayUserToken',
  'aiAgent.refreshGatewayToken',
  // sandbox execution mints a full LOBEHUB_JWT for `lh` commands
  // (`preprocessLhCommand`), which would bypass the key's scopes entirely
  'market.callCodeInterpreterTool',
  'market.execInSandbox',
  // marketplace credential management: list/decrypt/create/delete/share/inject
  // of external credentials — same class as the blocked connector/composio surfaces
  'market.creds.',
  // marketplace OIDC auth flows carry tokens
  'market.oidc.',
  // LobeHub Skill connections: run provider tools on the user's linked
  // third-party accounts, and authorize / refresh / revoke those links —
  // connector management, same class as `market.creds.` and composio
  'market.connect',
  // Market MCP publisher & GitHub-binding management: authorizes/revokes the
  // user's personal GitHub OAuth connection and publishes/unpublishes/deletes
  // public Marketplace listings — account-level publisher authority, never
  // granted to restricted API keys or device agent runs (`caller:act`).
  'market.mcp.',
  // the GitHub picker reads the user's connected GitHub account (private
  // repositories and branches) through their OAuth grant — connector data
  // outside the agent domain the rest of `environment` belongs to
  'environment.listGithub',
  // publishing decides who else can reach what an environment's directories
  // captured on the drive (a private one's left on the public drive stops
  // being hidden); that is drive state, which stays behind `sandboxStorage`
  // and so out of a restricted key's reach
  'environment.setEnvironmentVisibility',
];

export type TrpcScopeDecision = { scopes: ApiKeyScope[] } | { open: true } | { blocked: true };

/**
 * Decide what a restricted API key needs to call `path` (`namespace.proc`).
 * Unknown namespaces are blocked — fail closed, so a newly added router is
 * never silently exposed to restricted keys.
 */
export const requiredApiKeyScopeForTrpc = (
  path: string,
  type: 'query' | 'mutation' | 'subscription',
): TrpcScopeDecision => {
  if (TRPC_BLOCKED_PATH_PREFIXES.some((prefix) => path.startsWith(prefix)))
    return { blocked: true };

  const namespace = path.split('.')[0];
  const rule = TRPC_NAMESPACE_API_KEY_RULES[namespace];

  if (!rule || rule === 'blocked') return { blocked: true };

  const base =
    TRPC_PROCEDURE_SCOPE_GRANTS[path] ??
    (rule === 'open' ? null : 'any' in rule ? rule.any : type === 'query' ? rule.read : rule.write);

  // a namespace half with no scope grants nothing to restricted keys
  if (rule !== 'open' && !base) return { blocked: true };

  const scopes = [
    ...new Set([base, ...(TRPC_PROCEDURE_EXTRA_SCOPES[path] ?? [])].filter(Boolean)),
  ] as ApiKeyScope[];

  return scopes.length > 0 ? { scopes } : { open: true };
};

// ---------------------------------------------------------------------------
// OAuth projection: API key scope → OAuth scope
// ---------------------------------------------------------------------------

/**
 * The API key scopes an OAuth client may request, spelled exactly as the key
 * scopes (`agent:read`, `model:invoke`, …) so one catalog governs both
 * credentials. Full access (`*`) is not an OAuth scope: a third-party app always
 * names what it needs, and the user sees each capability on the consent page.
 */
export const OAUTH_API_SCOPES = API_KEY_SCOPES.filter(
  (scope): scope is Exclude<(typeof API_KEY_SCOPES)[number], typeof API_KEY_FULL_ACCESS_SCOPE> =>
    scope !== API_KEY_FULL_ACCESS_SCOPE,
);

export type OAuthApiScope = (typeof OAUTH_API_SCOPES)[number];

const OAUTH_API_SCOPE_SET: ReadonlySet<string> = new Set(OAUTH_API_SCOPES);

export const isOAuthApiScope = (scope: string): scope is OAuthApiScope =>
  OAUTH_API_SCOPE_SET.has(scope);

/**
 * Picks the API capability scopes out of an OAuth `scope` value (space
 * separated, as carried by an access token). OIDC scopes such as `openid` or
 * `offline_access` are not capabilities and are dropped.
 */
export const apiScopesFromOAuthScope = (scope?: string | null): OAuthApiScope[] => {
  if (!scope) return [];

  return [...new Set(scope.split(' ').filter(isOAuthApiScope))];
};
