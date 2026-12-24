type Schema = Record<string, any>;

interface OperationObject {
  'deprecated'?: boolean;
  'description'?: string;
  'operationId'?: string;
  'parameters'?: Schema[];
  'requestBody'?: { content?: Record<string, { example?: unknown; schema?: Schema }> };
  'responses'?: Record<
    string,
    { content?: Record<string, { schema?: Schema }>; description?: string }
  >;
  'security'?: unknown[];
  'summary'?: string;
  'tags'?: string[];
  'x-required-scopes'?: string[];
}

interface SpecDocument {
  components?: { schemas?: object };
  paths?: object;
}

const HTTP_METHODS = ['get', 'post', 'put', 'patch', 'delete'];
const SCHEMA_REF_PREFIX = '#/components/schemas/';
const MAX_DEPTH = 12;
const GUIDE_BASE = 'https://lobehub.com/docs/development/api';

const GUIDES: [slug: string, title: string, about: string][] = [
  ['overview', 'Overview and quick start', 'what the API covers and a first request'],
  [
    'authentication',
    'Authentication and scopes',
    'API keys, OIDC, X-Workspace-Id and the scope table',
  ],
  [
    'conventions',
    'Errors, pagination, rate limits and retries',
    'error codes, cursors, Idempotency-Key and retry advice',
  ],
  ['generation', 'Text, object, image, video and audio generation', 'one-shot model calls'],
  ['streaming', 'Streaming, runs and human approval', 'POST /responses, agent runs, approvals'],
  ['sdks', 'SDKs and file uploads', 'TypeScript SDK usage and multipart uploads'],
  ['versioning', 'Versioning and changelog', 'compatibility rules and the API changelog'],
];

const RULES = [
  'Authenticate every request with `Authorization: Bearer <token>`. The token is an API key (`sk-lh-...`) a person creates in Settings → API Keys, or an OIDC access token. Never invent one: ask the user for it.',
  'Most responses are an envelope `{ success: true, data, timestamp }`; read the payload from `data`. The reference below names the type of `data`.',
  'Errors answer `{ success: false, code, message, details?, requestId }`. Branch on `code`, not on `message`. `validation_error` lists each failing field in `details`. Quote `requestId` when reporting a problem.',
  'Each operation lists the API key scopes it needs. A 403 `insufficient_scope` means the key lacks one: tell the user which scope to add instead of retrying.',
  'Send `X-Workspace-Id` to act inside a workspace; omit it for personal data. A workspace API key is bound to its workspace, and a personal key cannot send the header.',
  'Lists take `limit` (1–100, default 20) and `cursor`. Follow `nextCursor` until it is `null`. Do not use the deprecated `page`, `pageSize` or `offset`.',
  'On 429 `rate_limited`, wait `Retry-After` seconds. Retry 500, 502 and 503 with backoff, and send the same `Idempotency-Key` header on every retry of a POST so it runs once.',
  'Long work is asynchronous: `POST /runs` and `POST /videos/generations` answer 202 with an id. Poll the resource or stream `GET /runs/{id}/events` instead of waiting on the first response.',
  'In TypeScript prefer the official SDK `@lobehub/sdk` (`createLobeHub({ apiKey })`): its method names are the operationIds listed here, such as `agents.list`.',
];

const isRecord = (value: unknown): value is Schema =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const wrap = (type: string) => (/[|&]/.test(type) ? `(${type})` : type);

const union = (types: string[]) => [...new Set(types)].join(' | ');

const indentLines = (text: string, indent: string) =>
  text
    .split('\n')
    .map((line, index) => (index === 0 ? line : `${indent}${line}`))
    .join('\n');

const renderObject = (schema: Schema, used: Set<string>, depth: number): string => {
  const properties = Object.entries(schema.properties as Record<string, Schema>);
  if (properties.length === 0) return 'Record<string, never>';
  const required = new Set<string>(Array.isArray(schema.required) ? schema.required : []);
  const lines = properties.map(([name, property]) => {
    const comment =
      isRecord(property) && typeof property.description === 'string'
        ? property.description
            .trim()
            .split('\n')
            .map((line: string) => `  // ${line}`.trimEnd())
            .join('\n') + '\n'
        : '';
    const key = /^[$A-Z_a-z][\w$]*$/.test(name) ? name : JSON.stringify(name);
    const optional = required.has(name) ? '' : '?';
    const type = indentLines(render(property, used, depth + 1), '  ');
    return `${comment}  ${key}${optional}: ${type};`;
  });
  return ['{', ...lines, '}'].join('\n');
};

const render = (schema: unknown, used: Set<string>, depth: number): string => {
  if (schema === true) return 'unknown';
  if (!isRecord(schema)) return 'unknown';
  if (depth > MAX_DEPTH) return 'unknown';

  if (typeof schema.$ref === 'string') {
    if (!schema.$ref.startsWith(SCHEMA_REF_PREFIX)) return 'unknown';
    const name = schema.$ref.slice(SCHEMA_REF_PREFIX.length);
    used.add(name);
    return name;
  }
  if ('const' in schema) return JSON.stringify(schema.const);
  if (Array.isArray(schema.enum)) return union(schema.enum.map((value) => JSON.stringify(value)));

  const variants = schema.anyOf ?? schema.oneOf;
  if (Array.isArray(variants))
    return union(variants.map((variant) => render(variant, used, depth)));
  if (Array.isArray(schema.allOf)) {
    return schema.allOf.map((part: unknown) => wrap(render(part, used, depth))).join(' & ');
  }

  if (Array.isArray(schema.type)) {
    return union(schema.type.map((type: string) => render({ ...schema, type }, used, depth)));
  }

  switch (schema.type) {
    case 'string': {
      return schema.format === 'binary' ? 'Blob' : 'string';
    }
    case 'integer':
    case 'number': {
      return 'number';
    }
    case 'boolean': {
      return 'boolean';
    }
    case 'null': {
      return 'null';
    }
    case 'array': {
      if (Array.isArray(schema.prefixItems)) {
        return `[${schema.prefixItems.map((item: unknown) => render(item, used, depth + 1)).join(', ')}]`;
      }
      return `${wrap(render(schema.items, used, depth + 1))}[]`;
    }
  }

  if (isRecord(schema.properties)) return renderObject(schema, used, depth);
  if (isRecord(schema.additionalProperties)) {
    return `Record<string, ${render(schema.additionalProperties, used, depth + 1)}>`;
  }
  if (schema.type === 'object' || schema.additionalProperties === true)
    return 'Record<string, unknown>';
  return 'unknown';
};

export const renderSchemaType = (schema: Schema, used: Set<string> = new Set()): string =>
  render(schema, used, 0);

interface Operation {
  method: string;
  op: OperationObject;
  path: string;
}

const collectOperations = (spec: SpecDocument) => {
  const groups = new Map<string, Operation[]>();
  const paths = (spec.paths ?? {}) as Record<string, Record<string, OperationObject | undefined>>;
  for (const [path, item] of Object.entries(paths)) {
    for (const method of HTTP_METHODS) {
      const op = item[method];
      if (!op) continue;
      const tag = op.tags?.[0] ?? 'other';
      const list = groups.get(tag) ?? [];
      list.push({ method, op, path });
      groups.set(tag, list);
    }
  }
  return groups;
};

const isPublic = (op: OperationObject) => Array.isArray(op.security) && op.security.length === 0;

const accessLabel = (op: OperationObject) => {
  if (isPublic(op)) return 'no auth';
  const scopes = op['x-required-scopes'] ?? [];
  if (scopes.length === 0) return 'any API key';
  if (scopes.includes('*')) return 'full-access API key';
  return `scopes: ${scopes.map((scope) => `\`${scope}\``).join(' + ')}`;
};

const operationLine = ({ method, op, path }: Operation) =>
  `- \`${method.toUpperCase()} ${path}\`: ${op.summary ?? op.operationId}${op.deprecated ? ' (deprecated)' : ''} (\`${op.operationId}\`; ${accessLabel(op)})`;

const header = (origin: string) => {
  const api = `${origin}/api/v1`;
  return [
    '# LobeHub API',
    '',
    `> REST API for LobeHub: agents, topics, messages, files, libraries, tasks, goals, agent runs, and text, object, image, video and audio generation. Base URL: ${api}. OpenAPI 3.1 spec: ${api}/openapi.json.`,
    '',
    '## Rules for callers',
    '',
    ...RULES.map((rule) => `- ${rule}`),
    '',
    '## Guides',
    '',
    ...GUIDES.map(([slug, title, about]) => `- [${title}](${GUIDE_BASE}/${slug}): ${about}`),
    '',
    '## Reference',
    '',
    `- [OpenAPI spec](${api}/openapi.json): machine-readable source of everything below`,
    `- [Interactive reference](${api}/docs): browsable docs with request examples`,
    `- [Full LLM reference](${api}/llms-full.txt): every operation with parameters, request and response types`,
    '',
  ];
};

export const renderLlmsIndex = (spec: SpecDocument, origin: string): string => {
  const lines = [...header(origin), '## Endpoints', ''];
  for (const [tag, operations] of collectOperations(spec)) {
    lines.push(`### ${tag}`, '', ...operations.map(operationLine), '');
  }
  return lines.join('\n');
};

const isEnvelope = (schema: Schema | undefined): schema is Schema =>
  isRecord(schema?.properties) &&
  schema.properties.success?.const === true &&
  'data' in schema.properties;

const codeBlock = (language: string, body: string) => ['```' + language, body, '```'];

const renderParameters = (op: OperationObject, used: Set<string>) =>
  (op.parameters ?? [])
    .filter(
      (parameter) => !parameter.$ref && !parameter.deprecated && !parameter.schema?.deprecated,
    )
    .map((parameter) => {
      const where = `${parameter.in}, ${parameter.required ? 'required' : 'optional'}`;
      const type = render(parameter.schema, used, 0).replaceAll('\n', ' ');
      const about = parameter.description ? `: ${parameter.description}` : '';
      return `- \`${parameter.name}\` (${where}) \`${type}\`${about}`;
    });

const renderOperation = (operation: Operation, used: Set<string>) => {
  const { method, op, path } = operation;
  const lines = [
    `### ${method.toUpperCase()} ${path}`,
    '',
    `${op.summary ?? ''} (\`${op.operationId}\`; ${accessLabel(op)})`.trim(),
    '',
  ];
  const description = op.description?.replace(/\s*\*\*API key scopes:\*\*[^\n]*$/, '').trim();
  if (description) lines.push(description, '');

  const parameters = renderParameters(op, used);
  if (parameters.length > 0) lines.push('Parameters:', '', ...parameters, '');

  for (const [mediaType, media] of Object.entries(op.requestBody?.content ?? {})) {
    lines.push(`Request body (${mediaType}):`, '');
    lines.push(...codeBlock('ts', render(media.schema, used, 0)), '');
    if (media.example !== undefined) {
      lines.push('Example:', '', ...codeBlock('json', JSON.stringify(media.example, null, 2)), '');
    }
  }

  const errors: string[] = [];
  for (const [status, response] of Object.entries(op.responses ?? {})) {
    if (!status.startsWith('2')) {
      errors.push(`${status} ${response.description ?? ''}`.trim());
      continue;
    }
    const content = Object.entries(response.content ?? {});
    if (content.length === 0) {
      lines.push(`Response ${status}: no body.`, '');
      continue;
    }
    const bodies = new Map<string, { enveloped: boolean; mediaTypes: string[]; type: string }>();
    for (const [mediaType, media] of content) {
      const enveloped = isEnvelope(media.schema);
      const type = render(enveloped ? media.schema!.properties.data : media.schema, used, 0);
      const key = `${enveloped}:${type}`;
      const body = bodies.get(key) ?? { enveloped, mediaTypes: [], type };
      body.mediaTypes.push(mediaType);
      bodies.set(key, body);
    }
    for (const { enveloped, mediaTypes, type } of bodies.values()) {
      const media =
        mediaTypes.length === 1 && mediaTypes[0] === 'application/json'
          ? ''
          : ` (${mediaTypes.map((mediaType) => `\`${mediaType}\``).join(', ')})`;
      const payload = enveloped ? ', payload in `data`' : '';
      lines.push(`Response ${status}${media}${payload}:`, '', ...codeBlock('ts', type), '');
    }
  }
  if (errors.length > 0) lines.push(`Errors: ${errors.join('; ')}`, '');
  return lines;
};

const renderSharedTypes = (schemas: Record<string, Schema>, used: Set<string>) => {
  const lines: string[] = [];
  const done = new Set<string>();
  const queue = [...used].sort();
  while (queue.length > 0) {
    const name = queue.shift()!;
    if (done.has(name) || !schemas[name]) continue;
    done.add(name);
    const nested = new Set<string>();
    const schema = schemas[name];
    const about = typeof schema.description === 'string' ? [schema.description.trim(), ''] : [];
    lines.push(
      `### ${name}`,
      '',
      ...about,
      ...codeBlock('ts', render({ ...schema, description: undefined }, nested, 0)),
      '',
    );
    for (const ref of [...nested].sort()) if (!done.has(ref)) queue.push(ref);
  }
  return lines;
};

export const renderLlmsFull = (spec: SpecDocument, origin: string): string => {
  const used = new Set<string>();
  const lines = [...header(origin), '## Endpoints', ''];
  for (const [tag, operations] of collectOperations(spec)) {
    lines.push(`## ${tag}`, '');
    for (const operation of operations) lines.push(...renderOperation(operation, used));
  }
  const shared = renderSharedTypes(
    (spec.components?.schemas ?? {}) as Record<string, Schema>,
    used,
  );
  if (shared.length > 0) lines.push('## Shared types', '', ...shared);
  return lines.join('\n');
};
