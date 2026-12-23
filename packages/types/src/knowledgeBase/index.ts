import type { FilesConfigItem } from '../user/settings/filesConfig';

export enum KnowledgeBaseTabs {
  Files = 'files',
  Settings = 'Settings',
  Testing = 'testing',
}

export interface KnowledgeBaseItem {
  /** The agent this knowledge base is dedicated to; its identity stands in for the library's own. */
  agent?: AgentKnowledgeSpaceOwner;
  avatar: string | null;

  createdAt: Date;
  description?: string | null;
  enabled?: boolean;

  id: string;

  isPublic: boolean | null;

  name: string;

  settings: any;
  // different types of knowledge bases need to be distinguished
  type: string | null;
  updatedAt: Date;
  /** Creator's user id — surfaced so the sidebar can gate creator-only actions. */
  userId?: string;
  /** Workspace-scoped visibility: `public` (default) or `private` (creator-only). */
  visibility?: 'private' | 'public';
}

/** How an agent's dedicated knowledge base is presented: by its agent. */
export interface AgentKnowledgeSpaceOwner {
  agentId: string;
  avatar: string | null;
  backgroundColor: string | null;
  description: string | null;
  /** The agent's display label; `null` when it has neither a name nor a title. */
  title: string | null;
}

/** An agent's dedicated knowledge base, identified to the user by its agent. */
export interface AgentKnowledgeSpaceItem extends AgentKnowledgeSpaceOwner {
  /** Opening text of the newest item; `null` when it has none to show, as an uploaded file. */
  excerpt: string | null;
  /** The knowledge base id; `null` until the agent's documents are first moved into one. */
  id: string | null;
  /** Documents and files the library shows, those still waiting to be moved in included. */
  itemCount: number;
  /** Some documents are still outside the library, so opening it has to move them in first. */
  pending: boolean;
  /** The most recently changed items, newest first; a taste of what is inside. */
  recentItems: { id: string; title: string }[];
  /** Latest change of a listed item; `null` for an empty library. */
  updatedAt: Date | null;
}

export interface CreateKnowledgeBaseParams {
  avatar?: string;
  /** Cover image: a preset key (`preset:<id>`) or an uploaded image URL. */
  cover?: string;
  description?: string;
  name: string;
  /** Workspace-scoped visibility for a newly created KB. Derived from the current resource-mode. */
  visibility?: 'private' | 'public';
}

export enum KnowledgeType {
  File = 'file',
  KnowledgeBase = 'knowledgeBase',
}

export interface KnowledgeItem {
  avatar?: string | null;
  content?: string;
  /** Creation time: one of the picker's sort orders. */
  createdAt?: Date | string;
  description?: string | null;
  enabled?: boolean;
  fileType?: string;
  id: string;
  /**
   * KB only: carries a `use`-level (No-access) resource-permission row, so
   * plain members cannot see or open it. The picker badges the icon with a
   * lock for managers.
   */
  memberRestricted?: boolean;
  name: string;
  /** Creator's user id — used by the picker to gate creator-only actions and identify ownership. */
  ownerUserId?: string;
  /** File only: bytes, so the picker can tell two similar documents apart. */
  size?: number;
  type: KnowledgeType;
  /** Last change: sorts the picker, and is shown next to a file's size. */
  updatedAt?: Date | string;
  /** Workspace-scoped visibility of the underlying resource (file or KB). */
  visibility?: 'private' | 'public';
}

export interface SystemEmbeddingConfig {
  embeddingModel: FilesConfigItem;
  queryMode: string;
  rerankerModel: FilesConfigItem;
}
