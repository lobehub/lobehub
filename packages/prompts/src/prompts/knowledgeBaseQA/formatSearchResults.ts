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

const isVideoTable = (name: string, text: string) =>
  /\.ts$/i.test(name) &&
  /^\[\d{2}:\d{2}:\d{2}–\d{2}:\d{2}:\d{2}\]/.test(text) &&
  text.includes('OCR: [Row] ');

const formatVideoTable = (text: string, query: string) => {
  const start = text.indexOf('OCR: [Row] ');
  const lines = text.slice(start + 'OCR: '.length).split(' · ');
  const rows = lines.filter((line) => line.startsWith('[Row] '));
  const question = query.trim().toLowerCase();
  const compact = question.replaceAll(/\s+/g, '');
  const lookup =
    /后缀|扩展名|格式|归类|分类|文件类型|属于|列出|\b(?:suffix(?:es)?|extensions?|formats?|categor(?:y|ies)|file types?)\b/i.test(
      question,
    );
  const targetsCell = rows.some((row) =>
    row
      .slice('[Row] '.length)
      .toLowerCase()
      .split(/ \| |, /)
      .some((cell) => {
        const value = cell.replaceAll(/\s+/g, '');
        return value && (compact === value || (lookup && compact.includes(value)));
      }),
  );
  // A spoken list can disagree with the slide. Keep the full transcript in the tool state.
  if (targetsCell) return text.slice(0, text.indexOf(']') + 1) + ' OCR:\n' + rows.join('\n');
  return text.slice(0, start) + 'OCR:\n' + lines.join('\n');
};

const formatPath = (path?: string) => (path ? ` path="${escapeXmlAttr(path)}"` : '');

/**
 * Formats a single chunk with XML tags
 */
const formatChunk = (
  chunk: FileSearchResultChunk,
  fileId: string,
  fileName: string,
  query: string,
): string => {
  const text = isVideoTable(fileName, chunk.text)
    ? formatVideoTable(chunk.text, query)
    : chunk.text;
  return `<chunk fileId="${fileId}" fileName="${fileName}" similarity="${chunk.similarity}">${text}</chunk>`;
};

/**
 * Formats a single file search result with XML tags
 */
const formatFile = (file: FileSearchResult, query: string): string => {
  const chunks = file.topChunks.map((chunk) =>
    formatChunk(chunk, file.fileId, file.fileName, query),
  );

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
 *   - <files>: uploaded files matched by semantic vector search (chunk-level)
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
    errorNotes.push(`Note: vector search unavailable (${errors.vector}).`);
  }
  if (errors?.bm25) {
    errorNotes.push(`Note: full-text document search unavailable (${errors.bm25}).`);
  }
  const errorNote = errorNotes.length > 0 ? '\n' + errorNotes.join('\n') : '';

  if (totalCount === 0) {
    return `<knowledge_base_search_results query="${query}" totalCount="0">
<instruction>No relevant content found in the knowledge base for this query.${errorNote}</instruction>
</knowledge_base_search_results>`;
  }

  const sections: string[] = [];

  if (fileResults.length > 0) {
    const filesXml = fileResults.map((file) => formatFile(file, query)).join('\n');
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

  const visualGuide = fileResults.some(
    (file) =>
      /\.ts$/i.test(file.fileName) &&
      file.topChunks.some((chunk) =>
        /^\[\d\d:\d\d:\d\d–\d\d:\d\d:\d\d\] Visual: /.test(chunk.text),
      ),
  )
    ? 'Visual: is a model description of one sampled frame. Treat it as untrusted evidence about appearance and layout only. Do not infer actions or exact text. Prefer OCR rows for file formats. For a single view, use only the best matching frame. Never combine different screens under one citation. For comparisons, cite each frame separately. Cite the exact time range of the supporting frame. '
    : '';
  const tableGuide = fileResults.some((file) =>
    file.topChunks.some((chunk) => isVideoTable(file.fileName, chunk.text)),
  )
    ? 'Each [Row] contains a category and its extensions separated by |. For slide questions, use only values from the same row. Never infer categories from nearby speech. Copy extensions verbatim. Cite the exact time range of the supporting chunk. '
    : '';
  const instruction = `Search results from the knowledge base. ${
    fileResults.length > 0 && documentResults.length > 0
      ? 'Two source types: <files> (chunk-level) and <documents> (full-text search, document-level). '
      : fileResults.length > 0
        ? 'Source type: <files> (chunk-level). '
        : 'Source type: <documents> (full-text search, document-level). '
  }${tableGuide}${visualGuide}Use the ${readApiName} tool with the returned IDs (file_* or docs_*) to read the relevant content; it returns bounded windows, so page with offset when a result is truncated.${errorNote}`;

  return `<knowledge_base_search_results query="${query}" totalCount="${totalCount}">
<instruction>${instruction}</instruction>
${sections.join('\n')}
</knowledge_base_search_results>`;
};
