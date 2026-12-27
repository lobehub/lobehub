import { beforeAll, describe, expect, it } from 'vitest';

import { renderLlmsFull, renderLlmsIndex, renderSchemaType } from './llms';

const ORIGIN = 'https://app.example.com';

const envelope = (data: Record<string, unknown>) => ({
  properties: {
    data,
    success: { const: true, type: 'boolean' },
    timestamp: { format: 'date-time', type: 'string' },
  },
  required: ['data', 'success', 'timestamp'],
  type: 'object',
});

const spec = {
  components: {
    parameters: {
      WorkspaceId: { in: 'header', name: 'X-Workspace-Id', schema: { type: 'string' } },
    },
    schemas: {
      Agent: {
        properties: { id: { type: 'string' }, owner: { $ref: '#/components/schemas/User' } },
        required: ['id', 'owner'],
        type: 'object',
      },
      Unused: { type: 'string' },
      User: { properties: { name: { type: 'string' } }, required: ['name'], type: 'object' },
    },
  },
  info: { title: 'LobeHub API', version: '1.0.0' },
  paths: {
    '/api/v1/agents': {
      get: {
        'description': 'Lists agents.\n\n**API key scopes:** `agent:read`.',
        'operationId': 'agents.list',
        'parameters': [
          { description: 'Page size.', in: 'query', name: 'limit', schema: { type: 'integer' } },
          { deprecated: true, in: 'query', name: 'page', schema: { type: 'integer' } },
          { $ref: '#/components/parameters/WorkspaceId' },
        ],
        'responses': {
          '200': {
            content: {
              'application/json': {
                schema: envelope({
                  properties: {
                    items: { items: { $ref: '#/components/schemas/Agent' }, type: 'array' },
                  },
                  required: ['items'],
                  type: 'object',
                }),
              },
            },
          },
          '401': { description: 'Authentication required' },
        },
        'summary': 'List agents',
        'tags': ['agents'],
        'x-required-scopes': ['agent:read'],
      },
    },
    '/api/v1/audio/speech': {
      post: {
        operationId: 'audio.createSpeech',
        responses: {
          '200': {
            content: {
              'audio/aac': { schema: { format: 'binary', type: 'string' } },
              'audio/mpeg': { schema: { format: 'binary', type: 'string' } },
            },
          },
        },
        summary: 'Create speech',
        tags: ['audio'],
      },
    },
    '/api/v1/health': {
      get: {
        operationId: 'health.check',
        responses: {
          '200': {
            content: {
              'application/json': {
                schema: {
                  properties: { status: { const: 'ok' } },
                  required: ['status'],
                  type: 'object',
                },
              },
            },
          },
        },
        security: [],
        summary: 'Health check',
        tags: ['health'],
      },
    },
    '/api/v1/text/generations': {
      post: {
        'operationId': 'text.generate',
        'requestBody': {
          content: {
            'application/json': {
              example: { prompt: 'Hi' },
              schema: {
                properties: { prompt: { type: 'string' } },
                required: ['prompt'],
                type: 'object',
              },
            },
          },
        },
        'responses': {
          '200': {
            content: {
              'application/json': {
                schema: envelope({
                  properties: { text: { type: 'string' } },
                  required: ['text'],
                  type: 'object',
                }),
              },
            },
          },
          '502': { description: 'Upstream error' },
        },
        'summary': 'Generate text',
        'tags': ['text'],
        'x-required-scopes': ['generation:write'],
      },
    },
  },
};

describe('renderSchemaType', () => {
  const render = (schema: Record<string, unknown>) => renderSchemaType(schema);

  it('renders nullable type arrays and anyOf branches as unions', () => {
    expect(render({ type: ['string', 'null'] })).toBe('string | null');
    expect(render({ anyOf: [{ type: 'integer' }, { type: 'null' }] })).toBe('number | null');
  });

  it('renders enums and consts as literal unions', () => {
    expect(render({ enum: ['queued', 'running'], type: 'string' })).toBe('"queued" | "running"');
    expect(render({ const: true })).toBe('true');
  });

  it('parenthesizes a union inside an array', () => {
    expect(render({ items: { type: ['string', 'null'] }, type: 'array' })).toBe(
      '(string | null)[]',
    );
  });

  it('marks optional properties and turns descriptions into comment lines', () => {
    expect(
      render({
        properties: {
          id: { description: 'Stable id.\nNever reused.', type: 'string' },
          title: { type: 'string' },
        },
        required: ['id'],
        type: 'object',
      }),
    ).toBe(
      [
        '{',
        '  // Stable id.',
        '  // Never reused.',
        '  id: string;',
        '  title?: string;',
        '}',
      ].join('\n'),
    );
  });

  it('renders maps and open objects as Record', () => {
    expect(render({ additionalProperties: { type: 'number' }, type: 'object' })).toBe(
      'Record<string, number>',
    );
    expect(render({ type: 'object' })).toBe('Record<string, unknown>');
    expect(render({})).toBe('unknown');
  });

  it('renders binary strings as Blob', () => {
    expect(render({ format: 'binary', type: 'string' })).toBe('Blob');
  });

  it('names component refs and records them', () => {
    const used = new Set<string>();
    expect(renderSchemaType({ $ref: '#/components/schemas/Agent' }, used)).toBe('Agent');
    expect([...used]).toEqual(['Agent']);
  });
});

describe('renderLlmsIndex', () => {
  const text = renderLlmsIndex(spec, ORIGIN);

  it('starts with an llms.txt title and summary that point at this deployment', () => {
    expect(text.startsWith('# LobeHub API\n\n> ')).toBe(true);
    expect(text).toContain(`${ORIGIN}/api/v1/openapi.json`);
    expect(text).toContain(`${ORIGIN}/api/v1/llms-full.txt`);
  });

  it('lists every operation under its tag with operationId and scopes', () => {
    expect(text).toContain('### agents');
    expect(text).toContain(
      '- `GET /api/v1/agents`: List agents (`agents.list`; scopes: `agent:read`)',
    );
    expect(text).toContain(
      '- `POST /api/v1/text/generations`: Generate text (`text.generate`; scopes: `generation:write`)',
    );
  });

  it('marks public operations instead of listing scopes', () => {
    expect(text).toContain('- `GET /api/v1/health`: Health check (`health.check`; no auth)');
  });
});

describe('renderLlmsFull', () => {
  const text = renderLlmsFull(spec, ORIGIN);

  it('documents parameters without deprecated ones or shared header refs', () => {
    const section = text.slice(
      text.indexOf('### GET /api/v1/agents'),
      text.indexOf('### GET /api/v1/health'),
    );
    expect(section).toContain('- `limit` (query, optional) `number`: Page size.');
    expect(section).not.toContain('`page`');
    expect(section).not.toContain('X-Workspace-Id');
  });

  it('drops the scopes sentence from descriptions, since the summary line carries it', () => {
    expect(text).toContain('Lists agents.');
    expect(text).not.toContain('**API key scopes:**');
  });

  it('shows the request body type and its example', () => {
    expect(text).toContain(
      'Request body (application/json):\n\n```ts\n{\n  prompt: string;\n}\n```',
    );
    expect(text).toContain('```json\n{\n  "prompt": "Hi"\n}\n```');
  });

  it('unwraps the success envelope to the type of data', () => {
    expect(text).toContain('Response 200, payload in `data`:\n\n```ts\n{\n  text: string;\n}\n```');
  });

  it('keeps a response without the envelope whole', () => {
    expect(text).toContain('Response 200:\n\n```ts\n{\n  status: "ok";\n}\n```');
  });

  it('groups media types that share a body type under one response', () => {
    expect(text).toContain('Response 200 (`audio/aac`, `audio/mpeg`):\n\n```ts\nBlob\n```');
    expect(text.match(/Response 200 \(/g)).toHaveLength(1);
  });

  it('lists error statuses', () => {
    expect(text).toContain('Errors: 502 Upstream error');
  });

  it('defines referenced components and the components they reference, but not unused ones', () => {
    expect(text).toContain('## Shared types');
    expect(text).toContain('### Agent\n\n```ts\n{\n  id: string;\n  owner: User;\n}\n```');
    expect(text).toContain('### User');
    expect(text).not.toContain('### Unused');
  });
});

describe('GET /api/v1/llms.txt and /api/v1/llms-full.txt', () => {
  let app: { request: (path: string) => Response | Promise<Response> };

  beforeAll(async () => {
    process.env.KEY_VAULTS_SECRET ??= 'openapi-llms-test';
    process.env.CLOUD_DATABASE_URL ??= 'postgresql://mock:mock@localhost:5432/mock';
    process.env.QSTASH_TOKEN ??= 'mock-qstash-token';
    process.env.APP_URL = 'https://app.example.com';
    ({ honoApp: app } = await import('./app'));
  }, 120_000);

  it('serves the index without authentication, built from the live routes', async () => {
    // A standalone server behind a proxy sees its bind address; the links still use APP_URL.
    const response = await app.request('http://0.0.0.0:3210/api/v1/llms.txt');
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/plain');
    const text = await response.text();
    expect(text).toContain('https://app.example.com/api/v1/openapi.json');
    expect(text).not.toContain('0.0.0.0');
    expect(text).toContain('- `POST /api/v1/text/generations`: Generate text (`text.generate`;');
  });

  it('serves the full reference with request and response types', async () => {
    const response = await app.request('http://app.example.com/api/v1/llms-full.txt');
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).toContain('### POST /api/v1/objects/generations');
    expect(text).toContain('## Shared types');
    expect(text).toContain('### RunEvent');
  });
});
