import type {
  UserMemoryEdgeRelation,
  UserMemoryEntityNameKind,
  UserMemoryEntityType,
  UserMemoryOperationActor,
  UserMemoryOperationGate,
  UserMemoryOperationState,
  UserMemoryOperationType,
  UserMemoryState,
  UserMemoryVisibility,
} from './structure';

/**
 * Display and consumption settings stored under `user_memories_entities.metadata.glossary`.
 * Keeps glossary capabilities unified on the entity table without an extra schema migration.
 */
export interface UserMemoryEntityGlossaryMeta {
  /** Allow passive scan & underline highlight in docs/channels without explicit `[[item]]`. */
  autoMatch?: boolean;
  /** Whether this entity is published into the Glossary view and `[[item]]` consumption layer. */
  enabled: boolean;
  /** Icon name or favicon URL shown next to inline terms. */
  icon?: string | null;
  /** Concise 1–2 sentence definition shown in hover preview cards. */
  shortDefinition?: string | null;
  /** External or internal reference link opened from the hover card. */
  url?: string | null;
}

export interface UserMemoryEntityNameItem {
  id: string;
  kind: UserMemoryEntityNameKind;
  name: string;
  normalized: string;
  sourceMemoryId: string | null;
}

export interface UserMemoryEntityRef {
  id: string;
  name: string;
  type: UserMemoryEntityType;
}

export interface UserMemoryEntityEdgeItem {
  direction: 'incoming' | 'outgoing';
  evidenceCount: number;
  id: string;
  otherEntity: UserMemoryEntityRef | null;
  otherMemoryId: string;
  relation: UserMemoryEdgeRelation;
}

export interface UserMemoryEntityOperationItem {
  actor: UserMemoryOperationActor;
  createdAt: Date;
  gate: UserMemoryOperationGate;
  id: string;
  op: UserMemoryOperationType;
  reason: string | null;
  state: UserMemoryOperationState;
}

/** Compact entity/term shape for lists, `[[` completion pickers, and hover preview cards. */
export interface UserMemoryEntitySummary {
  agentId: string | null;
  /** True when created by pipeline/agent and not yet verified or edited by a human. */
  aiGenerated: boolean;
  createdAt: Date;
  description: string | null;
  edgeCount: number;
  glossary: UserMemoryEntityGlossaryMeta | null;
  id: string;
  isSelf: boolean;
  name: string;
  names: UserMemoryEntityNameItem[];
  parentEntityId: string | null;
  projectId: string | null;
  relationship: string | null;
  role: string | null;
  state: UserMemoryState;
  type: UserMemoryEntityType;
  updatedAt: Date;
  userId: string | null;
  userLocked: boolean;
  userMemoryId: string | null;
  visibility: UserMemoryVisibility;
  workspaceId: string | null;
}

/** Full entity/term view for the management drawer/page. */
export interface UserMemoryEntityDetail extends UserMemoryEntitySummary {
  children: UserMemoryEntityRef[];
  edges: UserMemoryEntityEdgeItem[];
  operations: UserMemoryEntityOperationItem[];
  parent: UserMemoryEntityRef | null;
}

export type UserMemoryEntityScope = 'all' | 'personal' | 'workspace';

export interface ListUserMemoryEntitiesParams {
  aiGeneratedOnly?: boolean;
  autoMatchOnly?: boolean;
  glossaryOnly?: boolean;
  includeSuperseded?: boolean;
  limit?: number;
  offset?: number;
  publicOnly?: boolean;
  query?: string;
  scope?: UserMemoryEntityScope;
  states?: UserMemoryState[];
  types?: UserMemoryEntityType[];
}

export interface ListUserMemoryEntitiesResult {
  items: UserMemoryEntitySummary[];
  total: number;
}

export interface CreateUserMemoryEntityParams {
  actor?: UserMemoryOperationActor;
  agentId?: string | null;
  description?: string | null;
  glossary?: UserMemoryEntityGlossaryMeta | null;
  isSelf?: boolean;
  name: string;
  names?: Array<{ kind?: UserMemoryEntityNameKind; name: string }>;
  parentEntityId?: string | null;
  projectId?: string | null;
  reason?: string;
  relationship?: string | null;
  role?: string | null;
  scope?: 'personal' | 'workspace';
  state?: UserMemoryState;
  type?: UserMemoryEntityType;
  visibility?: UserMemoryVisibility;
}

export interface UpdateUserMemoryEntityParams {
  actor?: UserMemoryOperationActor;
  description?: string | null;
  glossary?: UserMemoryEntityGlossaryMeta | null;
  name?: string;
  parentEntityId?: string | null;
  reason?: string;
  relationship?: string | null;
  role?: string | null;
  state?: UserMemoryState;
  type?: UserMemoryEntityType;
  userLocked?: boolean;
  visibility?: UserMemoryVisibility;
}

export interface MergeUserMemoryEntitiesParams {
  actor?: UserMemoryOperationActor;
  /** Kind assigned to the source entity's canonical name when moved onto the target. */
  keepSourceNameAs?: UserMemoryEntityNameKind;
  reason?: string;
  sourceEntityId: string;
  targetEntityId: string;
}

export interface SuggestUserMemoryEntitiesParams {
  glossaryOnly?: boolean;
  includeHypothesis?: boolean;
  limit?: number;
  publicOnly?: boolean;
  query: string;
}

export interface UserMemoryEntitySuggestion {
  entity: UserMemoryEntitySummary;
  matchedBy: 'canonical' | UserMemoryEntityNameKind;
  matchedText: string;
}

export type UserMemoryEntityResolveStatus = 'resolved' | 'ambiguous' | 'wrong_name' | 'not_found';

export interface ResolveUserMemoryEntityNamesParams {
  includeHypothesis?: boolean;
  names: string[];
  publicOnly?: boolean;
}

export interface ResolvedUserMemoryEntityMatch {
  entities: UserMemoryEntitySummary[];
  input: string;
  normalized: string;
  status: UserMemoryEntityResolveStatus;
}
