import { Hono } from 'hono';

import { API_KEY_FULL_ACCESS_SCOPE } from '@/const/apiKeyScope';

import { example } from '../common/examples';
import { routeDoc } from '../common/openapi';
import { zValidator } from '../common/validator';
import { DataTransferController } from '../controllers/data-transfer.controller';
import { requireAuth } from '../middleware/auth';
import { requireApiKeyScope } from '../middleware/permission-check';
import {
  CreateExportRequestSchema,
  ExportIdParamSchema,
  ExportSchema,
} from '../types/data-transfer.type';

/**
 * Data export — the REST twin of the tRPC `exporter` router.
 *
 * A `json` export is a whole-account backup: settings (including stored
 * provider keys and market tokens), provider and model configuration, agents
 * and conversations. That is why the tRPC catalog blocks `exporter` for
 * restricted keys, and the same holds here — only a full-access key (`*`), a
 * session or an OIDC token may export. Inside a workspace the shared procedure
 * additionally reserves it for the workspace owner.
 */
const ExportsRoutes = new Hono();

const fullAccess = requireApiKeyScope(API_KEY_FULL_ACCESS_SCOPE);

const EXPORT_EXAMPLE = {
  downloadUrl: 'https://files.lobehub.com/exports/…?X-Amz-Signature=…',
  expiresAt: '2026-01-15T09:30:00.000Z',
  filename: '2026-01-15-09-20_LobeHub-data.json',
  format: 'json' as const,
  id: '3f2c8b1e-7d4a-4c1f-9b2e-5a6d7c8e9f01',
  size: 48_213,
  status: 'completed' as const,
};

/** POST /api/v1/exports */
ExportsRoutes.post(
  '/',
  routeDoc({
    data: ExportSchema,
    description:
      'Exports your data and stores the file privately for download. `format: "json"` dumps the whole account — or, with `X-Workspace-Id`, the workspace (owner only) — in the shape `POST /imports` accepts with `source: "export"`. It is built in the background, the same export as Settings → Data: the response is `processing` (or the export already running), and `GET /exports/{id}` reports it until it is `completed` with a signed `downloadUrl`. Only the newest `json` export is kept. `format: "pdf"` renders the given Markdown and is `completed` at once; it is kept for 24 hours. Needs a full-access API key because the dump contains stored credentials. 503 when the server has no file storage.',
    errors: [404, 503],
    operationId: 'exports.create',
    requestExample: example(CreateExportRequestSchema, { format: 'json' }),
    responseExample: EXPORT_EXAMPLE,
    status: 202,
    summary: 'Export account or workspace data',
    tags: ['exports'],
  }),
  requireAuth,
  fullAccess,
  zValidator('json', CreateExportRequestSchema),
  async (c) => new DataTransferController().createExport(c),
);

/** GET /api/v1/exports/:id */
ExportsRoutes.get(
  '/:id',
  routeDoc({
    data: ExportSchema,
    description:
      'Status of an export and, once `completed`, a fresh signed `downloadUrl`. An export is visible only to the caller who made it, in the workspace it was made in; any other id, a `json` export replaced by a newer one, or a `pdf` past its 24 hours answers 404.',
    errors: [404, 503],
    operationId: 'exports.get',
    responseExample: EXPORT_EXAMPLE,
    summary: 'Get an export',
    tags: ['exports'],
  }),
  requireAuth,
  fullAccess,
  zValidator('param', ExportIdParamSchema),
  async (c) => new DataTransferController().getExport(c),
);

export default ExportsRoutes;
