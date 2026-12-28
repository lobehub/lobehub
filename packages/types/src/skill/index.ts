import { z } from 'zod';

// ===== Manifest Schema =====

export const skillAuthorSchema = z.object({
  name: z.string(),
  url: z.string().url().optional(),
});

export const skillManifestSchema = z
  .object({
    // Author can be either a string or an object (for compatibility with market skills)
    author: z.union([z.string(), skillAuthorSchema]).optional(),

    // Required: skill description
    description: z.string().min(1, 'Skill description is required'),

    license: z.string().optional(),

    // Required fields
    name: z.string().min(1, 'Skill name is required'),

    permissions: z.array(z.string()).optional(),

    // Project main repository URL
    // e.g. https://github.com/lobehub/skills
    repository: z.string().url().optional(),

    // Source URL where the skill was imported from
    // e.g. https://github.com/lobehub/skills/tree/main/code-review or https://example.com/skill.md
    sourceUrl: z.string().url().optional(),

    // Optional fields
    version: z.string().optional(),
  })
  .passthrough();

export type SkillManifest = z.infer<typeof skillManifestSchema>;
export type SkillAuthor = z.infer<typeof skillAuthorSchema>;

// ===== Builtin Skill =====

export interface BuiltinSkill {
  avatar?: string;
  content: string;
  /**
   * The user cannot open the skill: not its activation result in the conversation,
   * nor its row in the agent's skill list, nor a reference it read. Display only:
   * the text is still stored in the message.
   */
  contentPrivate?: boolean;
  description: string;
  identifier: string;
  name: string;
  /**
   * Inline resources for builtin skills.
   * Key is the file path (e.g. "kb/README.md").
   * Use `content` field in SkillResourceMeta to inline text content.
   */
  resources?: Record<string, SkillResourceMeta>;
  source: 'builtin';
  /**
   * Optional friendly title for UI display. When unset, the inspector and
   * render layers fall back to `name` (which carries the raw identifier).
   * Agent-document skill bundles (`agent-skills:<filename>`) set this so the
   * activateSkill result shows e.g. "LOBE Annotation Cleanup" instead of
   * the raw `agent-skills:lobe-annotation-cleanup`.
   */
  title?: string;
  /**
   * Declared in the skill's own `SKILL.md` frontmatter and parsed from it, so a
   * copy materialized onto a builder's disk carries the version it was installed
   * at. Lets an installer compare an existing copy against the latest bundle
   * instead of blindly overwriting or blindly skipping.
   */
  version?: string;
}

export type BuiltinSkillManifest = Pick<
  BuiltinSkill,
  'avatar' | 'contentPrivate' | 'description' | 'identifier' | 'name' | 'source' | 'title'
> & {
  /** On for every agent in auto mode until that agent turns it off. */
  enabledByDefault?: boolean;
};

// ===== Skill Source =====

export type SkillSource = 'builtin' | 'market' | 'user';

// ===== Skill Registry (ownership, versions, bindings) =====

/**
 * Who can see a library skill inside its workspace; ignored in personal mode.
 * A skill owned by one agent (`ownerAgentId`) mirrors that agent's visibility.
 */
export const SKILL_VISIBILITY = ['private', 'public'] as const;
export type SkillVisibility = (typeof SKILL_VISIBILITY)[number];

/**
 * How an agent bound to a library skill picks its version: `latest` follows
 * every new version, `pinned` stays on `pinnedVersion`.
 */
export const SKILL_BINDING_VERSION_POLICY = ['latest', 'pinned'] as const;
export type SkillBindingVersionPolicy = (typeof SKILL_BINDING_VERSION_POLICY)[number];

/**
 * Where a skill came from. For a fork: the upstream at the exact version it was
 * copied from — the base of a later three-way merge with newer upstream
 * versions. For a library skill moved into one agent (`library`): the identifier
 * it had there, which it takes back when it returns, and the source it already
 * carried.
 */
export type SkillForkSource =
  | { identifier: string; kind: 'library'; previous?: SkillForkSource }
  | { kind: 'skill'; skillId: string; version: number }
  | { identifier: string; kind: 'market'; version: string }
  | { commit: string; kind: 'github'; owner: string; path: string; repo: string };

/** Where a skill version came from, for history and audit surfaces. */
export interface SkillVersionOrigin {
  /** The agent that wrote it from a conversation, when one did. */
  agentId?: string;
  /** For `rollback`: the version whose content this one republishes. */
  fromVersion?: number;
  kind: 'agent' | 'editor' | 'fork' | 'import' | 'migration' | 'rollback' | 'system';
  /** The operation the write ran in, when one did. */
  operationId?: string;
  /** What the write changed for the user, in plain words: the line the version history shows. */
  summary?: string;
}

// ===== Parsed Skill =====

export interface ParsedSkill {
  content: string;
  manifest: SkillManifest;
  raw: string;
}

export interface ParsedZipSkill {
  content: string;
  manifest: SkillManifest;
  resources: Map<string, Buffer>;
  /**
   * Repacked skill directory ZIP buffer (only when repackSkillZip=true)
   * Used for GitHub imports to store only the skill directory, not the full repo
   */
  skillZipBuffer?: Buffer;
  zipHash?: string;
}

// ===== Resource Types =====

export interface SkillResourceMeta {
  /**
   * Inline text content for builtin skill resources.
   * When set, the resource is served directly from memory instead of S3.
   */
  content?: string;
  documentId?: string;
  fileHash: string;
  size: number;
}

export interface SkillResourceTreeNode {
  children?: SkillResourceTreeNode[];
  content?: string;
  name: string;
  path: string;
  type: 'file' | 'directory';
}

export interface SkillResourceContent {
  content: string;
  encoding: 'utf8' | 'base64';
  fileHash: string;
  fileType: string;
  fullPath?: string;
  path: string;
  size: number;
}

// ===== Skill Item (full structure, for detail queries) =====

export interface GitHubSkillUpstream {
  /** Absent when a legacy import did not record its installed revision. */
  installedCommit?: string;
  /** Fingerprint of editable fields when this package was installed. */
  installedFingerprint?: string;
  owner: string;
  path: string;
  /** HEAD follows the default branch. A full commit SHA is pinned. */
  ref: string;
  repo: string;
}

export type GitHubSkillCheck =
  | { status: 'current' | 'missing' | 'unavailable' | 'limited' | 'pinned' }
  | { revision: string; status: 'chooseRef' }
  | { commit: string; localChanges: boolean; revision: string; status: 'update' };

export interface SkillItem {
  content?: string | null;
  createdAt: Date;
  description?: string | null;
  editorData?: Record<string, any> | null;
  id: string;
  identifier: string;
  /** Newest published version; null for a skill written before versions existed. */
  latestVersion?: number | null;
  manifest: SkillManifest;
  name: string;
  /** The agent this skill belongs to; null for a library skill. */
  ownerAgentId?: string | null;
  resources?: Record<string, SkillResourceMeta> | null;
  source: SkillSource;
  updatedAt: Date;
  upstream?: GitHubSkillUpstream | null;
  /** Creator attribution — drives the workspace row-level manage gate. */
  userId?: string | null;
  visibility?: SkillVisibility;
  zipFileHash?: string | null;
}

// ===== Skill List Item (simplified structure, for list queries) =====

export interface SkillListItem {
  createdAt: Date;
  description?: string | null;
  id: string;
  identifier: string;
  /** Newest published version; null for a skill written before versions existed. */
  latestVersion?: number | null;
  manifest: SkillManifest;
  name: string;
  /** The agent this skill belongs to; null for a library skill. */
  ownerAgentId?: string | null;
  source: SkillSource;
  /** The first-level heading of its `SKILL.md`; null without one. */
  title?: string | null;
  updatedAt: Date;
  upstream?: GitHubSkillUpstream | null;
  /** Creator attribution — drives the workspace row-level manage gate. */
  userId?: string | null;
  visibility?: SkillVisibility;
  zipFileHash?: string | null;
}

// ===== Service Input Types =====

export interface CreateSkillInput {
  content: string;
  description: string;
  identifier?: string;
  name: string;
}

export interface ImportZipInput {
  /** Replace the installed skill that has the package's name. Without it that import is a conflict. */
  overwrite?: boolean;
  zipFileId: string;
}

export interface PublishSkillPackageInput {
  /** The version the package was made from; `0` for a skill that has none yet. */
  baseVersion?: number;
  /** Publish even when the library moved past `baseVersion`. */
  force?: boolean;
  /** The skill to publish to. Without it the package's name decides. */
  id?: string;
  /** Shown in the version history. */
  note?: string;
  zipFileId: string;
}

/** A library skill as one consistent read: the version, and where its files are. */
export interface SkillPackage {
  /** `SKILL.md` without its front matter; newer than the archive's after an edit in the app. */
  content: string;
  description: string;
  id: string;
  manifest: SkillManifest;
  name: string;
  /** Files beside `SKILL.md`, by path. */
  resourcePaths: string[];
  version: number;
  /** Null for a skill that was written in the app and never packaged. */
  zipUrl: string | null;
}

export interface ImportGitHubInput {
  branch?: string;
  gitUrl: string;
}

export interface ImportUrlInput {
  url: string;
}

export interface UpdateSkillInput {
  content?: string;
  description?: string;
  id: string;
  manifest?: Partial<SkillManifest>;
  name?: string;
}

// ===== Import Result Types =====

export type SkillImportStatus = 'created' | 'updated' | 'unchanged';

export interface SkillImportResult {
  skill: SkillItem;
  status: SkillImportStatus;
}

export interface GitHubSkillSelection {
  path: string;
  /** Installed row and revision observed during discovery, or null for a new skill. */
  revision: string | null;
}

export interface GitHubSkillCandidate extends GitHubSkillSelection {
  description: string;
  name: string;
  status: 'new' | 'update' | 'unchanged' | 'conflict' | 'forbidden' | 'invalid';
}

export interface GitHubSkillDiscovery {
  candidates: GitHubSkillCandidate[];
  /** Commit the scan was read at; the import pins the same one. */
  commit: string;
  /** Library the scan ran against; an import into another library is refused. */
  scope: string;
}

export interface GitHubSkillBatchInput {
  commit: string;
  gitUrl: string;
  scope: string;
  selections: GitHubSkillSelection[];
}

export interface GitHubSkillOutcome {
  path: string;
  status: SkillImportStatus | 'failed' | 'conflict' | 'forbidden';
}
