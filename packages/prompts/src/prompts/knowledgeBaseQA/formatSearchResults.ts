import { escapeXmlAttr } from '../search/xmlEscape';

export interface FileSearchResultChunk {
  similarity: number;
  text: string;
}

export interface FileSearchResult {
  fileId: string;
  fileName: string;
  /** Location in its library; tells files with the same name apart. Absent at the root. */
  path?: string;
  relevanceScore: number;
  topChunks: FileSearchResultChunk[];
}

export interface DocumentSearchResult {
  documentId: string;
  fileId?: string;
  knowledgeBaseId: string;
  /** Location in its library; tells documents with the same title apart. Absent at the root. */
  path?: string;
  relevance: number;
  snippet: string;
  title: string;
}

export interface SearchResultErrors {
  bm25?: string;
  keyword?: string;
  vector?: string;
}

const formatPath = (path?: string) => (path ? ` path="${escapeXmlAttr(path)}"` : '');

/**
 * Formats a single chunk with XML tags
 */
const formatChunk = (chunk: FileSearchResultChunk, fileId: string, fileName: string): string => {
  return `<chunk fileId="${fileId}" fileName="${fileName}" similarity="${chunk.similarity}">${chunk.text}</chunk>`;
};

/**
 * Formats a single file search result with XML tags
 */
const formatFile = (file: FileSearchResult): string => {
  const chunks = file.topChunks.map((chunk) => formatChunk(chunk, file.fileId, file.fileName));

  return `<file id="${file.fileId}" name="${file.fileName}"${formatPath(file.path)} relevanceScore="${file.relevanceScore}">
${chunks.join('\n')}
</file>`;
};

/**
 * Formats a single document search result (BM25 hit on a KB document) with XML tags.
 * Documents return only a snippet — agent should call readKnowledge with the docs_* id
 * (or file_* id when present, for parsed-file documents) to fetch the full content.
 */
const formatDocument = (doc: DocumentSearchResult): string => {
  const fileIdAttr = doc.fileId ? ` fileId="${doc.fileId}"` : '';
  return `<document id="${doc.documentId}"${fileIdAttr} title="${doc.title}"${formatPath(doc.path)} relevance="${doc.relevance}" knowledgeBaseId="${doc.knowledgeBaseId}">
<snippet>${doc.snippet}</snippet>
</document>`;
};

/**
 * Formats knowledge base search results into an XML structure.
 * Two source types:
 *   - <files>: uploaded files matched by vector or keyword search (chunk-level)
 *   - <documents>: inline documents matched by full-text search (document-level)
 */
export const formatSearchResults = (
  fileResults: FileSearchResult[],
  query: string,
  documentResults: DocumentSearchResult[] = [],
  errors?: SearchResultErrors,
  /** The API that reads a result in full. */
  readApiName = 'readKnowledge',
): string => {
  const totalCount = fileResults.length + documentResults.length;

  const errorNotes: string[] = [];
  if (errors?.keyword) errorNotes.push('Note: video keyword search unavailable.');
  if (errors?.vector) {
    errorNotes.push(
      fileResults.length
        ? `Note: vector search unavailable (${errors.vector}).`
        : `Note: vector search unavailable (${errors.vector}); only document results returned.`,
    );
  }
  if (errors?.bm25) {
    errorNotes.push(
      `Note: full-text document search unavailable (${errors.bm25}); only file chunk results returned.`,
    );
  }
  const errorNote = errorNotes.length > 0 ? '\n' + errorNotes.join('\n') : '';

  if (totalCount === 0) {
    return `<knowledge_base_search_results query="${query}" totalCount="0">
<instruction>No relevant content found in the knowledge base for this query.${errorNote}</instruction>
</knowledge_base_search_results>`;
  }

  const sections: string[] = [];

  if (fileResults.length > 0) {
    const filesXml = fileResults.map((file) => formatFile(file)).join('\n');
    sections.push(`<files totalCount="${fileResults.length}">
${filesXml}
</files>`);
  }

  if (documentResults.length > 0) {
    const docsXml = documentResults.map((doc) => formatDocument(doc)).join('\n');
    sections.push(`<documents totalCount="${documentResults.length}">
${docsXml}
</documents>`);
  }

  const hasTimedExcerpts = fileResults.some((file) =>
    file.topChunks.some((chunk) => /^\[\d{2}:\d{2}:\d{2}–\d{2}:\d{2}:\d{2}\]/.test(chunk.text)),
  );
  const fileSource = hasTimedExcerpts
    ? '<files> (chunk-level)'
    : '<files> (vector search, chunk-level)';
  const citationGuide = hasTimedExcerpts
    ? 'For timestamped excerpts, cite the exact time range from each supporting chunk in plain text. Do not invent or combine time ranges. '
    : '';
  const instruction = `Search results from the knowledge base. ${
    fileResults.length > 0 && documentResults.length > 0
      ? `Two source types: ${fileSource} and <documents> (full-text search, document-level). `
      : fileResults.length > 0
        ? `Source type: ${fileSource}. `
        : 'Source type: <documents> (full-text search, document-level). '
  }${citationGuide}Use the ${readApiName} tool with the returned IDs (file_* or docs_*) to read the relevant content; it returns bounded windows, so page with offset when a result is truncated.${errorNote}`;

  return `<knowledge_base_search_results query="${query}" totalCount="${totalCount}">
<instruction>${instruction}</instruction>
${sections.join('\n')}
</knowledge_base_search_results>`;
};
