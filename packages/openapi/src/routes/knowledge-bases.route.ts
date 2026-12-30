import { Hono } from 'hono';

import { getAllScopePermissions } from '@/utils/rbac';

import { routeDoc } from '../common/openapi';
import { zValidator } from '../common/validator';
import { KnowledgeBaseController } from '../controllers/knowledge-base.controller';
import { RetrievalController } from '../controllers/retrieval.controller';
import { requireAnyPermission } from '../middleware';
import { requireAuth } from '../middleware/auth';
import { DeletedResourceSchema } from '../types/common.type';
import { FileListResponseSchema } from '../types/file.type';
import {
  CreateKnowledgeBaseSchema,
  KnowledgeBaseDetailResponseSchema,
  KnowledgeBaseFileBatchSchema,
  KnowledgeBaseFileListQuerySchema,
  KnowledgeBaseFileOperationResultSchema,
  KnowledgeBaseIdParamSchema,
  KnowledgeBaseListQuerySchema,
  KnowledgeBaseListResponseSchema,
  MoveKnowledgeBaseFilesSchema,
  UpdateKnowledgeBaseSchema,
} from '../types/knowledge-base.type';
import {
  KnowledgeBaseSearchRequestSchema,
  KnowledgeBaseSearchResultSchema,
} from '../types/retrieval.type';

const app = new Hono();

/**
 * Get knowledge base list
 * GET /knowledge-bases
 *
 * Query parameters:
 * - page: number (optional) - Page number, default 1
 * - pageSize: number (optional) - Items per page, default 20, max 100
 * - keyword: string (optional) - Search keyword (matches name or description)
 */
app.get(
  '/',
  routeDoc({
    data: KnowledgeBaseListResponseSchema,
    summary: 'List knowledge bases',
    tags: ['knowledge-bases'],
  }),
  requireAuth,
  requireAnyPermission(
    getAllScopePermissions('KNOWLEDGE_BASE_READ'),
    'You do not have permission to view knowledge base list',
  ),
  zValidator('query', KnowledgeBaseListQuerySchema),
  async (c) => {
    const controller = new KnowledgeBaseController();
    return await controller.getKnowledgeBases(c);
  },
);

/**
 * Create a knowledge base
 * POST /knowledge-bases
 * Content-Type: application/json
 *
 * Request body:
 * {
 *   "name": "Knowledge base name",
 *   "description": "Knowledge base description (optional)",
 *   "avatar": "Avatar URL (optional)"
 * }
 */
app.post(
  '/',
  routeDoc({
    data: KnowledgeBaseDetailResponseSchema,
    summary: 'Create a knowledge base',
    tags: ['knowledge-bases'],
  }),
  requireAuth,
  requireAnyPermission(
    getAllScopePermissions('KNOWLEDGE_BASE_CREATE'),
    'You do not have permission to create a knowledge base',
  ),
  zValidator('json', CreateKnowledgeBaseSchema),
  async (c) => {
    const controller = new KnowledgeBaseController();
    return await controller.createKnowledgeBase(c);
  },
);

/**
 * Get knowledge base details
 * GET /knowledge-bases/:id
 *
 * Path parameters:
 * - id: string (required) - Knowledge base ID
 */
app.get(
  '/:id',
  routeDoc({
    data: KnowledgeBaseDetailResponseSchema,
    errors: [404],
    summary: 'Get a knowledge base',
    tags: ['knowledge-bases'],
  }),
  requireAuth,
  requireAnyPermission(
    getAllScopePermissions('KNOWLEDGE_BASE_READ'),
    'You do not have permission to view knowledge base details',
  ),
  zValidator('param', KnowledgeBaseIdParamSchema),
  async (c) => {
    const controller = new KnowledgeBaseController();
    return await controller.getKnowledgeBase(c);
  },
);

/**
 * Update a knowledge base
 * PATCH /knowledge-bases/:id
 * Content-Type: application/json
 *
 * Path parameters:
 * - id: string (required) - Knowledge base ID
 *
 * Request body:
 * {
 *   "name": "New name (optional)",
 *   "description": "New description (optional)",
 *   "avatar": "New avatar URL (optional)"
 * }
 */
app.patch(
  '/:id',
  routeDoc({
    data: KnowledgeBaseDetailResponseSchema,
    errors: [404],
    summary: 'Update a knowledge base',
    tags: ['knowledge-bases'],
  }),
  requireAuth,
  requireAnyPermission(
    getAllScopePermissions('KNOWLEDGE_BASE_UPDATE'),
    'You do not have permission to update a knowledge base',
  ),
  zValidator('param', KnowledgeBaseIdParamSchema),
  zValidator('json', UpdateKnowledgeBaseSchema),
  async (c) => {
    const controller = new KnowledgeBaseController();
    return await controller.updateKnowledgeBase(c);
  },
);

/**
 * Delete a knowledge base
 * DELETE /knowledge-bases/:id
 *
 * Path parameters:
 * - id: string (required) - Knowledge base ID
 */
app.delete(
  '/:id',
  routeDoc({
    data: DeletedResourceSchema,
    description: 'Also deletes the files that belong to no other knowledge base.',
    errors: [404],
    summary: 'Delete a knowledge base',
    tags: ['knowledge-bases'],
  }),
  requireAuth,
  requireAnyPermission(
    getAllScopePermissions('KNOWLEDGE_BASE_DELETE'),
    'You do not have permission to delete a knowledge base',
  ),
  zValidator('param', KnowledgeBaseIdParamSchema),
  async (c) => {
    const controller = new KnowledgeBaseController();
    return await controller.deleteKnowledgeBase(c);
  },
);

/**
 * Get the file list for a specific knowledge base
 * GET /knowledge-bases/:id/files
 *
 * Path parameters:
 * - id: string (required) - Knowledge base ID
 *
 * Query parameters:
 * - page: number (optional) - Page number; when only page is provided, defaults pageSize=20
 * - pageSize: number (optional) - Items per page, max 100; when only pageSize is provided, defaults page=1
 * - fileType: string (optional) - File type filter
 * - keyword: string (optional) - Search keyword (matches file name)
 *
 * Notes:
 * - When page/pageSize are omitted, defaults to page 1 with 20 items
 */
app.get(
  '/:id/files',
  routeDoc({
    data: FileListResponseSchema,
    errors: [404],
    summary: 'List the files of a knowledge base',
    tags: ['knowledge-bases'],
  }),
  requireAuth,
  requireAnyPermission(
    getAllScopePermissions('KNOWLEDGE_BASE_READ'),
    'You do not have permission to view knowledge base file list',
  ),
  zValidator('param', KnowledgeBaseIdParamSchema),
  zValidator('query', KnowledgeBaseFileListQuerySchema),
  async (c) => {
    const controller = new KnowledgeBaseController();
    return await controller.getKnowledgeBaseFiles(c);
  },
);

/**
 * Batch add file associations to a knowledge base
 * POST /knowledge-bases/:id/files/batch
 */
app.post(
  '/:id/files/batch',
  routeDoc({
    operationId: 'knowledgeBases.addFiles',
    data: KnowledgeBaseFileOperationResultSchema,
    errors: [404],
    summary: 'Add files to a knowledge base',
    tags: ['knowledge-bases'],
  }),
  requireAuth,
  requireAnyPermission(
    getAllScopePermissions('KNOWLEDGE_BASE_UPDATE'),
    'You do not have permission to update knowledge base files',
  ),
  zValidator('param', KnowledgeBaseIdParamSchema),
  zValidator('json', KnowledgeBaseFileBatchSchema),
  async (c) => {
    const controller = new KnowledgeBaseController();
    return await controller.addFilesToKnowledgeBase(c);
  },
);

/**
 * Batch remove file associations from a knowledge base
 * DELETE /knowledge-bases/:id/files/batch
 */
app.delete(
  '/:id/files/batch',
  routeDoc({
    operationId: 'knowledgeBases.removeFiles',
    data: KnowledgeBaseFileOperationResultSchema,
    description:
      'Detaches the files from the knowledge base without deleting them, and reports per file which ones were detached.',
    errors: [404],
    summary: 'Remove files from a knowledge base',
    tags: ['knowledge-bases'],
  }),
  requireAuth,
  requireAnyPermission(
    getAllScopePermissions('KNOWLEDGE_BASE_UPDATE'),
    'You do not have permission to update knowledge base files',
  ),
  zValidator('param', KnowledgeBaseIdParamSchema),
  zValidator('json', KnowledgeBaseFileBatchSchema),
  async (c) => {
    const controller = new KnowledgeBaseController();
    return await controller.removeFilesFromKnowledgeBase(c);
  },
);

/**
 * Batch move files from the current knowledge base to a target knowledge base
 * POST /knowledge-bases/:id/files/move
 */
app.post(
  '/:id/files/move',
  routeDoc({
    operationId: 'knowledgeBases.moveFiles',
    data: KnowledgeBaseFileOperationResultSchema,
    errors: [404],
    summary: 'Move files to another knowledge base',
    tags: ['knowledge-bases'],
  }),
  requireAuth,
  requireAnyPermission(
    getAllScopePermissions('KNOWLEDGE_BASE_UPDATE'),
    'You do not have permission to update knowledge base files',
  ),
  zValidator('param', KnowledgeBaseIdParamSchema),
  zValidator('json', MoveKnowledgeBaseFilesSchema),
  async (c) => {
    const controller = new KnowledgeBaseController();
    return await controller.moveFilesBetweenKnowledgeBases(c);
  },
);

/**
 * Semantic search inside a knowledge base
 * POST /knowledge-bases/:id/search
 *
 * Vector search over the base's files plus full-text search over the documents
 * written directly into it.
 */
app.post(
  '/:id/search',
  routeDoc({
    data: KnowledgeBaseSearchResultSchema,
    description:
      'Embeds `query` and ranks the chunks of every file in the knowledge base by cosine similarity (`chunks`, grouped per file in `files`), and runs a full-text search over the documents stored in it (`documents`). Answers 404 when the knowledge base is not visible to the caller, 403 when it is restricted for the caller, 401 / 429 when the embedding provider rejects the deployment key or quota, and 500 `upstream_error` when the provider fails otherwise and nothing matched.',
    errors: [404, 429],
    operationId: 'knowledgeBases.search',
    summary: 'Semantic search in a knowledge base',
    tags: ['knowledge-bases'],
  }),
  requireAuth,
  requireAnyPermission(
    getAllScopePermissions('KNOWLEDGE_BASE_READ'),
    'You do not have permission to search this knowledge base',
  ),
  zValidator('param', KnowledgeBaseIdParamSchema),
  zValidator('json', KnowledgeBaseSearchRequestSchema),
  async (c) => new RetrievalController().searchKnowledgeBase(c),
);

export default app;
