export const AGENT_DOCUMENT_CATEGORY = 'document';
export const AGENT_DOCUMENT_SKILL_CATEGORY = 'skill';
export const AGENT_DOCUMENT_WEB_CATEGORY = 'web';

export const AGENT_DOCUMENT_SOURCE_TYPE = 'agent';
export const AGENT_SIGNAL_SOURCE_TYPE = 'agent-signal';
export const DERIVED_DOCUMENT_SOURCE_TYPE = 'document';
export const WEB_DOCUMENT_SOURCE_TYPE = 'web';

export const AGENT_DOCUMENT_FILE_TYPE = 'agent/document';
export const AGENT_PLAN_FILE_TYPE = 'agent/plan';
/** A verify criterion's detailed judging instruction / rule body. */
export const VERIFY_INSTRUCTION_FILE_TYPE = 'verify/instruction';
/** A user's memory persona document backed by the canonical `documents` table. */
export const USER_MEMORY_PERSONA_FILE_TYPE = 'memory/persona';
export const CUSTOM_DOCUMENT_FILE_TYPE = 'custom/document';
export const CUSTOM_FOLDER_FILE_TYPE = 'custom/folder';
/**
 * A page whose `content` is a self-contained HTML document, rendered in a
 * sandboxed frame instead of the rich-text editor. It never carries editorData.
 */
export const HTML_DOCUMENT_FILE_TYPE = 'custom/html';

export const MARKDOWN_MIME_TYPES = ['text/markdown', 'text/x-markdown'];

export const MARKDOWN_DOCUMENT_FILE_TYPES = ['markdown', ...MARKDOWN_MIME_TYPES];

export const EDITOR_DOCUMENT_SOURCE_TYPES = [
  AGENT_DOCUMENT_SOURCE_TYPE,
  AGENT_SIGNAL_SOURCE_TYPE,
  DERIVED_DOCUMENT_SOURCE_TYPE,
];

/**
 * `documents.source_type` values machine-generated rows carry. User-facing
 * page/resource listings exclude these by default so agent working artifacts
 * (tool outputs, skill bundles) don't flood the library.
 */
/** Folder holding an agent's archived tool results; runtime data, never browsable content. */
export const AGENT_TOOL_RESULTS_DIR_NAME = '.tool-results';

export const AGENT_ARTIFACT_SOURCE_TYPES = ['agent', 'agent-signal'] as const;

/**
 * `documents.source_type` values a user-authored Page row carries in the DB.
 * `DocumentSourceType.EDITOR` ('editor') is stamped client-side on in-memory
 * drafts only and never reaches the database — keep it out of SQL filters.
 */
export const PAGE_DOCUMENT_SOURCE_TYPES: string[] = ['file', 'api'];

export const PAGE_DOCUMENT_FILE_TYPES: string[] = [
  CUSTOM_DOCUMENT_FILE_TYPE,
  HTML_DOCUMENT_FILE_TYPE,
  'application/pdf',
];

/**
 * `documents.source_type` values that represent user- or agent-authored Pages
 * and Notebook documents counted toward the personal authored document cap.
 */
export const AUTHORED_DOCUMENT_SOURCE_TYPES = ['api', 'topic'] as const;

/**
 * `documents.file_type` values on authored rows that represent tree folders or
 * runtime metadata rather than user-facing authored documents.
 */
export const EXCLUDED_AUTHORED_DOCUMENT_FILE_TYPES = [
  CUSTOM_FOLDER_FILE_TYPE,
  AGENT_PLAN_FILE_TYPE,
  AGENT_DOCUMENT_FILE_TYPE,
  VERIFY_INSTRUCTION_FILE_TYPE,
  USER_MEMORY_PERSONA_FILE_TYPE,
] as const;

/**
 * Whether an authored document row with `fileType` counts as an authored
 * document (Pages and Notebook documents), excluding folders, agent
 * plans/documents, verify instructions and skill bundle entries.
 */
export const isCountedAuthoredDocumentFileType = (
  fileType: string = CUSTOM_DOCUMENT_FILE_TYPE,
): boolean =>
  !(EXCLUDED_AUTHORED_DOCUMENT_FILE_TYPES as readonly string[]).includes(fileType) &&
  !fileType.startsWith('skills/') &&
  !fileType.startsWith('skill/');

/**
 * Whether a persisted `documents` row counts toward a personal user's total
 * authored document cap.
 */
export const isCountedAuthoredDocument = (doc: {
  fileType?: string | null;
  sourceType?: string | null;
}): boolean =>
  Boolean(
    doc.sourceType &&
    (AUTHORED_DOCUMENT_SOURCE_TYPES as readonly string[]).includes(doc.sourceType),
  ) && isCountedAuthoredDocumentFileType(doc.fileType ?? CUSTOM_DOCUMENT_FILE_TYPE);

/**
 * Whether a name ends in a file extension (`config.json`). Document names are often
 * titles, so the part after the last dot must look like one: a version number
 * (`Release 0.7.1`) or the rest of a sentence is not an extension.
 */
export const hasFilenameExtension = (filename: string): boolean =>
  /(?:^|[^.])\.[a-z][\w+-]*$/i.test(filename);
