import { Hono } from 'hono';

import { getAllScopePermissions } from '@/utils/rbac';

import {
  example,
  FILE_LIST_EXAMPLE,
  QUERY_FILES_EXAMPLE,
  QUERY_FILES_RESULT_EXAMPLE,
} from '../common/examples';
import { routeDoc } from '../common/openapi';
import { zValidator } from '../common/validator';
import { FileController } from '../controllers/file.controller';
import { RetrievalController } from '../controllers/retrieval.controller';
import { requireAnyPermission } from '../middleware';
import { requireAuth } from '../middleware/auth';
import { DeletedResourceSchema } from '../types/common.type';
import {
  BatchFileUploadResponseSchema,
  BatchGetFilesRequestSchema,
  BatchGetFilesResponseSchema,
  FileChunkRequestSchema,
  FileChunkStatusResponseSchema,
  FileChunkTaskResponseSchema,
  FileDetailSchema,
  FileIdParamSchema,
  FileListQuerySchema,
  FileListResponseSchema,
  FileParseRequestSchema,
  FileParseResultSchema,
  FileUrlRequestSchema,
  FileUrlResponseSchema,
  UpdateFileSchema,
} from '../types/file.type';
import {
  FileSearchRequestSchema,
  FileSearchResultSchema,
  FileTaskAcceptedSchema,
} from '../types/retrieval.type';

const app = new Hono();

/**
 * Get file list
 * GET /files
 *
 * Query parameters:
 * - page: number (optional) - Page number, default 1
 * - pageSize: number (optional) - Items per page, default 20, max 100
 * - fileType: string (optional) - File type filter
 * - keyword: string (optional) - Search keyword
 * - userId: string (optional) - User ID; if provided, returns files for the specified user
 * - knowledgeBaseId: string (optional) - Knowledge base ID, filter files belonging to the specified knowledge base
 * - updatedAtStart: string (optional) - Update time start (ISO 8601 format, e.g. 2024-01-01T00:00:00Z)
 * - updatedAtEnd: string (optional) - Update time end (ISO 8601 format, e.g. 2024-12-31T23:59:59Z)
 */
app.get(
  '/',
  routeDoc({
    data: FileListResponseSchema,
    responseExample: FILE_LIST_EXAMPLE,
    summary: 'List files',
    tags: ['files'],
  }),
  requireAuth,
  requireAnyPermission(
    getAllScopePermissions('FILE_READ'),
    'You do not have permission to view file list',
  ),
  zValidator('query', FileListQuerySchema),
  async (c) => {
    const fileController = new FileController();
    return await fileController.getFiles(c);
  },
);

/**
 * Upload a file and return the corresponding file record
 * The file URL is auto-generated based on the S3 type; accessibility depends on S3 permission settings
 * POST /files
 * Content-Type: multipart/form-data
 *
 * Form fields:
 * - file: File (required) - The file to upload
 * - knowledgeBaseId: string (optional) - Knowledge base ID
 * - agentId: string (optional) - Agent ID; resolved to sessionId first for file association
 * - sessionId: string (optional) - Session ID; if provided, creates a file-session association
 * - skipCheckFileType: boolean (optional) - Whether to skip file type check
 * - directory: string (optional) - Upload directory
 * - skipDeduplication: boolean (optional) - Whether to skip content deduplication
 */
app.post(
  '/',
  routeDoc({
    data: FileDetailSchema,
    errors: [400],
    requestBody: {
      content: {
        'multipart/form-data': {
          schema: {
            properties: {
              agentId: { type: 'string' },
              directory: { type: 'string' },
              file: { format: 'binary', type: 'string' },
              knowledgeBaseId: { type: 'string' },
              sessionId: { type: 'string' },
              skipCheckFileType: { type: 'boolean' },
              skipDeduplication: { type: 'boolean' },
            },
            required: ['file'],
            type: 'object',
          },
        },
      },
      required: true,
    },
    summary: 'Upload a file and return the corresponding file record',
    tags: ['files'],
  }),
  requireAuth,
  requireAnyPermission(
    getAllScopePermissions('FILE_UPLOAD'),
    'You do not have permission to upload files',
  ),
  async (c) => {
    const fileController = new FileController();
    return await fileController.uploadFile(c);
  },
);

/**
 * Get file details
 * GET /files/:id
 *
 * Path parameters:
 * - id: string (required) - File ID
 */
app.get(
  '/:id',
  routeDoc({
    data: FileDetailSchema,
    description:
      'Non-image files include their parse result. A file that does not exist answers 400.',
    summary: 'Get a file',
    tags: ['files'],
  }),
  requireAuth,
  requireAnyPermission(
    getAllScopePermissions('FILE_READ'),
    'You do not have permission to get file details',
  ),
  zValidator('param', FileIdParamSchema),
  async (c) => {
    const fileController = new FileController();
    return await fileController.getFile(c);
  },
);

/**
 * Get file access URL
 * GET /files/:id/url
 *
 * Path parameters:
 * - id: string (required) - File ID
 *
 * Query parameters:
 * - expiresIn: number (optional) - URL expiration time (seconds), default 3600
 */
app.get(
  '/:id/url',
  routeDoc({
    data: FileUrlResponseSchema,
    summary: 'Get a pre-signed file URL',
    tags: ['files'],
  }),
  requireAuth,
  requireAnyPermission(
    getAllScopePermissions('FILE_READ'),
    'You do not have permission to get file access URL',
  ),
  zValidator('param', FileIdParamSchema),
  zValidator('query', FileUrlRequestSchema),
  async (c) => {
    const fileController = new FileController();
    return await fileController.getFileUrl(c);
  },
);

/**
 * Update a file
 * PATCH /files/:id
 *
 * Path parameters:
 * - id: string (required) - File ID
 *
 * Request body (JSON):
 * {
 *   "knowledgeBaseId": "kb-id" | null (optional) - Knowledge base ID; pass null to remove association
 * }
 */
app.patch(
  '/:id',
  routeDoc({
    data: FileDetailSchema,
    errors: [404],
    summary: 'Update a file',
    tags: ['files'],
  }),
  requireAuth,
  requireAnyPermission(
    getAllScopePermissions('FILE_UPDATE'),
    'You do not have permission to update a file',
  ),
  zValidator('param', FileIdParamSchema),
  zValidator('json', UpdateFileSchema),
  async (c) => {
    const fileController = new FileController();
    return await fileController.updateFile(c);
  },
);

/**
 * Delete a file
 * DELETE /files/:id
 *
 * Path parameters:
 * - id: string (required) - File ID
 */
app.delete(
  '/:id',
  routeDoc({ data: DeletedResourceSchema, summary: 'Delete a file', tags: ['files'] }),
  requireAuth,
  requireAnyPermission(
    getAllScopePermissions('FILE_DELETE'),
    'You do not have permission to delete a file',
  ),
  zValidator('param', FileIdParamSchema),
  async (c) => {
    const fileController = new FileController();
    return await fileController.deleteFile(c);
  },
);

/**
 * Parse file content
 * POST /files/:id/parses
 *
 * Path parameters:
 * - id: string (required) - File ID
 *
 * Query parameters:
 *
 * Features:
 * - Parses the text content of document files (PDF, Word, Excel, etc.)
 * - Supports skipping already-parsed files to avoid duplicate parsing
 * - Returns the parsed text content and metadata
 */
app.post(
  '/:id/parses',
  routeDoc({
    operationId: 'files.parse',
    data: FileParseResultSchema,
    description:
      'Extracts the text content of a document file. Answers 400 when the file type does not support parsing and 422 when parsing the file fails.',
    errors: [400, 404, 422],
    summary: 'Parse file content',
    tags: ['files'],
  }),
  requireAuth,
  requireAnyPermission(
    getAllScopePermissions('FILE_UPDATE'),
    'You do not have permission to parse file content',
  ),
  zValidator('param', FileIdParamSchema),
  zValidator('query', FileParseRequestSchema),
  async (c) => {
    const fileController = new FileController();
    return await fileController.parseFile(c);
  },
);

/**
 * Trigger file chunking task (optional: auto-trigger embedding)
 * POST /files/:id/chunks
 *
 * Path parameters:
 * - id: string (required) - File ID
 *
 * Request body (JSON):
 * - skipExist?: boolean - Whether to skip existing chunking tasks/results
 * - autoEmbedding?: boolean - Whether to automatically trigger embedding after chunking succeeds
 */
app.post(
  '/:id/chunks',
  routeDoc({
    data: FileChunkTaskResponseSchema,
    summary: 'Start a file chunking task',
    tags: ['files'],
  }),
  requireAuth,
  requireAnyPermission(
    getAllScopePermissions('FILE_UPDATE'),
    'You do not have permission to create chunking tasks',
  ),
  zValidator('param', FileIdParamSchema),
  zValidator('json', FileChunkRequestSchema),
  async (c) => {
    const fileController = new FileController();
    return await fileController.createChunkTask(c);
  },
);

/**
 * Query file chunking results and status
 * GET /files/:id/chunks
 *
 * Path parameters:
 * - id: string (required) - File ID
 *
 * Features:
 * - Query file chunking task status (in progress / succeeded / failed)
 * - Returns the current chunk count
 * - Also returns embedding task status and other related information
 */
app.get(
  '/:id/chunks',
  routeDoc({
    data: FileChunkStatusResponseSchema,
    summary: 'Get file chunking status',
    tags: ['files'],
  }),
  requireAuth,
  requireAnyPermission(
    getAllScopePermissions('FILE_READ'),
    'You do not have permission to view file chunking status',
  ),
  zValidator('param', FileIdParamSchema),
  async (c) => {
    const fileController = new FileController();
    return await fileController.getFileChunkStatus(c);
  },
);

/**
 * Batch file upload
 * POST /files/batches
 * Content-Type: multipart/form-data
 *
 * Form fields:
 * - files: File[] (required) - List of files to upload
 * - knowledgeBaseId: string (optional) - Knowledge base ID
 * - agentId: string (optional) - Agent ID; resolved to sessionId first for file association
 * - sessionId: string (optional) - Session ID; if provided, creates a file-session association
 * - skipCheckFileType: boolean (optional) - Whether to skip file type check
 * - directory: string (optional) - Upload directory
 * - skipExist: boolean (optional) - Whether to skip existing parse results, default false
 */
app.post(
  '/batches',
  routeDoc({
    operationId: 'files.uploadBatch',
    data: BatchFileUploadResponseSchema,
    errors: [400],
    requestBody: {
      content: {
        'multipart/form-data': {
          schema: {
            properties: {
              agentId: { type: 'string' },
              directory: { type: 'string' },
              files: {
                items: { format: 'binary', type: 'string' },
                maxItems: 20,
                minItems: 1,
                type: 'array',
              },
              knowledgeBaseId: { type: 'string' },
              sessionId: { type: 'string' },
              skipCheckFileType: { type: 'boolean' },
            },
            required: ['files'],
            type: 'object',
          },
        },
      },
      required: true,
    },
    summary: 'Batch file upload',
    tags: ['files'],
  }),
  requireAuth,
  requireAnyPermission(
    getAllScopePermissions('FILE_UPLOAD'),
    'You do not have permission to batch upload files',
  ),
  async (c) => {
    const fileController = new FileController();
    return await fileController.batchUploadFiles(c);
  },
);

/**
 * Batch get file details
 * POST /files/queries
 * Content-Type: application/json
 *
 * Request body:
 * {
 *   "fileIds": ["file1", "file2", "file3"]
 * }
 *
 * Features:
 * - Batch retrieve file details by a list of file IDs
 * - Returns success and failure statistics
 */
app.post(
  '/queries',
  routeDoc({
    operationId: 'files.query',
    data: BatchGetFilesResponseSchema,
    requestExample: example(BatchGetFilesRequestSchema, QUERY_FILES_EXAMPLE),
    responseExample: QUERY_FILES_RESULT_EXAMPLE,
    summary: 'Get several files',
    tags: ['files'],
  }),
  requireAuth,
  requireAnyPermission(
    getAllScopePermissions('FILE_READ'),
    'You do not have permission to batch get file details',
  ),
  zValidator('json', BatchGetFilesRequestSchema),
  async (c) => {
    const fileController = new FileController();
    return await fileController.queries(c);
  },
);

/**
 * Semantic search over a set of files
 * POST /files/search
 *
 * Embeds `query` and returns the closest chunks of the listed files, with their
 * similarity and source file — the retrieval step of RAG.
 */
app.post(
  '/search',
  routeDoc({
    data: FileSearchResultSchema,
    description:
      'Embeds `query` with the deployment embedding model and ranks the chunks of `fileIds` by cosine similarity. Files must be parsed and embedded first (`POST /files/{id}/chunks` with `autoEmbedding`, or `POST /files/{id}/embeddings`). Answers 404 when any file is not visible to the caller, 403 when a file sits in a knowledge base restricted for the caller, 401 / 429 when the embedding provider rejects the deployment key or quota, and 500 `upstream_error` when the provider fails otherwise.',
    errors: [404, 429],
    operationId: 'files.search',
    summary: 'Semantic search across files',
    tags: ['files'],
  }),
  requireAuth,
  requireAnyPermission(
    getAllScopePermissions('FILE_READ'),
    'You do not have permission to search files',
  ),
  zValidator('json', FileSearchRequestSchema),
  async (c) => new RetrievalController().searchFiles(c),
);

/**
 * Queue embedding of a file's chunks
 * POST /files/:id/embeddings
 *
 * Gated on `file:write` like the other file-indexing routes here
 * (`POST /files/:id/chunks`, `/parses`), not on the `knowledge:*` scope the
 * tRPC `chunk` router uses: indexing is a write to the file itself.
 */
app.post(
  '/:id/embeddings',
  routeDoc({
    data: FileTaskAcceptedSchema,
    description:
      'Vectorizes the chunks of an already-parsed file so it becomes searchable. Runs asynchronously; poll `GET /files/{id}/chunks` for `embeddingStatus`. Answers 409 when the file has no chunks yet.',
    errors: [404, 409],
    operationId: 'files.embed',
    status: 202,
    summary: 'Start a file embedding task',
    tags: ['files'],
  }),
  requireAuth,
  requireAnyPermission(
    getAllScopePermissions('FILE_UPDATE'),
    'You do not have permission to embed this file',
  ),
  zValidator('param', FileIdParamSchema),
  async (c) => new RetrievalController().embedFile(c),
);

/**
 * Retry parsing a file into chunks
 * POST /files/:id/parses/retry
 */
app.post(
  '/:id/parses/retry',
  routeDoc({
    data: FileTaskAcceptedSchema,
    description:
      'Discards the previous chunking task (typically a failed one) and queues a new one. Runs asynchronously; poll `GET /files/{id}/chunks` for `chunkingStatus`. Answers 422, without discarding the previous task, when no loader supports the file extension; 403 when the file sits in a knowledge base restricted for the caller.',
    errors: [404, 422],
    operationId: 'files.retryParse',
    status: 202,
    summary: 'Retry parsing a file into chunks',
    tags: ['files'],
  }),
  requireAuth,
  requireAnyPermission(
    getAllScopePermissions('FILE_UPDATE'),
    'You do not have permission to parse this file',
  ),
  zValidator('param', FileIdParamSchema),
  async (c) => new RetrievalController().retryParse(c),
);

export default app;
