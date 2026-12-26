export enum FilesTabs {
  All = 'all',
  Audios = 'audios',
  Documents = 'documents',
  /**
   * Raw data files that are neither media nor human-readable documents,
   * e.g. json / zip / octet-stream uploads.
   */
  Files = 'files',
  Home = 'home',
  Images = 'images',
  Pages = 'pages',
  Videos = 'videos',
  Websites = 'websites',
}

export enum FileSource {
  /**
   * Evidence artifact backing an acceptance check — a screenshot, execution log
   * or DOM snapshot produced by a verification run. Owned by the report, not by
   * the user's library.
   */
  Acceptance = 'acceptance',
  /** Original upload owned by an agent's document tree rather than the resource library. */
  AgentDocument = 'agent-document',
  /** A file in an artboard's folder; counted toward storage, owned by the artboard. */
  Artboard = 'artboard',
  Canvas = 'canvas',
  /** Attachment sent in a public agent's conversation; shared with the conversation, not the library. */
  ChatAttachment = 'chat-attachment',
  ImageGeneration = 'image_generation',
  /** Audio recording owned by a meeting (`meetings.audio_file_id`), not the resource library. */
  Meeting = 'meeting',
  MusicGeneration = 'music_generation',
  PageEditor = 'page-editor',
  /**
   * A file a skill package holds: a binary file beside its `SKILL.md`, or a
   * published version's archive. Owned by the skill, not by the library.
   */
  Skill = 'skill',
  /**
   * Image an agent's tool returned — a Claude Code `Read` on an image file —
   * uploaded so the tool card can preview it. Owned by that message, not by
   * the user's library.
   */
  ToolResult = 'tool-result',
  VideoGeneration = 'video_generation',
  /** A version of a Work saved from an editor; owned by the Work, not by the library. */
  WorkVersion = 'work-version',
}

/**
 * What a file belongs to. Every file references exactly one object, recorded
 * when it is uploaded: `library` is the user's own material (the Drive,
 * knowledge bases, folders); the others are attachments of the object they were
 * uploaded for. A file without a ref type predates refs and is treated as
 * `library`.
 */
export const FILE_REF_TYPES = [
  'library',
  'message',
  'channel_message',
  'document',
  'avatar',
  'generation',
  'other',
] as const;
export type FileRefType = (typeof FILE_REF_TYPES)[number];

/**
 * The object behind an `avatar` or `other` ref, kept in `files.metadata.refKind`
 * so the place that uses the file can be named and opened.
 */
export const FILE_REF_KINDS = [
  // avatar
  'agent',
  'chat_group',
  'knowledge_base',
  'oauth_app',
  'project',
  'user',
  'workspace',
  // other
  'acceptance',
  'artboard',
  'canvas',
  'feedback',
  'memory',
  'sandbox',
  'skill',
] as const;
export type FileRefKind = (typeof FILE_REF_KINDS)[number];

/**
 * The ref a client upload names. It never carries the owning object's id: the
 * server binds that when it saves the object. `kind` names the object behind
 * `avatar` and `other` (agent, workspace, meeting, …), kept in
 * `files.metadata.refKind`.
 */
export interface FileUploadRef {
  kind?: FileRefKind;
  type: FileRefType;
}

/**
 * A file's ref. `id` is the owning object's id, empty for `library` and for an
 * ref that does not exist yet at upload time (a message not yet sent); it is
 * bound once that object is created.
 */
export interface FileRef extends FileUploadRef {
  /**
   * Set by the server only: the writer named no ref (Lobot, an older client) and
   * nothing else said what the file is for, so `library` is a guess. Kept in
   * `files.metadata.refDefaulted` until a message that sends the fresh upload
   * claims it (`bindFileRef`).
   */
  defaulted?: boolean;
  id?: string | null;
}

/** The ref of a file the user put in their library. */
export const LIBRARY_FILE_REF: FileRef = { type: 'library' };

const SOURCE_REF_TYPES: Partial<Record<string, FileRefType>> = {
  [FileSource.Acceptance]: 'other',
  [FileSource.AgentDocument]: 'document',
  [FileSource.Artboard]: 'other',
  [FileSource.Canvas]: 'other',
  [FileSource.ChatAttachment]: 'message',
  [FileSource.ImageGeneration]: 'generation',
  [FileSource.Meeting]: 'other',
  [FileSource.MusicGeneration]: 'generation',
  [FileSource.PageEditor]: 'document',
  [FileSource.Skill]: 'other',
  [FileSource.ToolResult]: 'message',
  [FileSource.VideoGeneration]: 'generation',
};

/**
 * The ref type a file's `source` names, for a file whose writer named no
 * ref (an older client, an operation-token upload, a file from before refs);
 * `undefined` when the source says nothing about what the file belongs to.
 */
export const refTypeOfSource = (source: string | null | undefined): FileRefType | undefined =>
  source ? SOURCE_REF_TYPES[source] : undefined;

/**
 * Sources whose files are attachments of some other surface rather than library
 * resources. They stay fully readable through the surface that owns them (an
 * acceptance report renders its evidence via `verify_evidence.file_id`, and an
 * agent document previews its original upload via `documents.file_id`), but
 * never show up in the resource library listings — a single verification run
 * uploads hundreds of artifacts and would otherwise bury real content.
 *
 * The one way back in is an explicit `ResourceSourceFilter.Acceptance` request:
 * the user asked for evidence, so burying it no longer applies.
 * That exception only reveals acceptance evidence; agent uploads and meeting audio stay hidden.
 */
export const LIBRARY_HIDDEN_FILE_SOURCES: FileSource[] = [
  FileSource.Acceptance,
  FileSource.AgentDocument,
  FileSource.Artboard,
  FileSource.Canvas,
  FileSource.Meeting,
  FileSource.ToolResult,
  FileSource.ChatAttachment,
  FileSource.Skill,
  FileSource.WorkVersion,
];

/** Sources a generation model wrote, as opposed to anything a human put there. */
export const AI_GENERATED_FILE_SOURCES: FileSource[] = [
  FileSource.ImageGeneration,
  FileSource.MusicGeneration,
  FileSource.VideoGeneration,
];

const FILE_SOURCE_VALUES = new Set<string>(Object.values(FileSource));

/**
 * Narrow a caller-supplied source to a known value.
 *
 * Uploads carry `source` as a free-form string on the wire (older clients are
 * out there and a rejected upload over an attribution hint is a bad trade), so
 * an unrecognised value is dropped rather than persisted or thrown on.
 */
export const toFileSource = (source?: string | null): FileSource | undefined =>
  source && FILE_SOURCE_VALUES.has(source) ? (source as FileSource) : undefined;

export interface FileItem {
  content?: string;
  createdAt: Date;
  enabled?: boolean;
  id: string;
  name: string;
  /** Original character count when the parsed `content` was cut at parse time. */
  originalCharCount?: number;
  size: number;
  source?: FileSource | null;
  type: string;
  updatedAt: Date;
  url: string;
}

export * from './list';
export * from './upload';
export * from './usage';
