import type { Client } from '@modelcontextprotocol/client';
import { z } from 'zod';

import { collectCatalog } from './catalog';
import { mcpTasksExtension } from './tasks';
import type { MCPClientParams } from './types';

const name = z.string().min(1).max(256);
const uri = z.string().min(1).max(4096);
const args = z
  .record(name, z.string().max(4096))
  .refine((values) => Object.keys(values).length <= 64);
const resource = z.union([
  z.object({ uri }).strict(),
  z.object({ uriTemplate: uri, values: args }).strict(),
]);

/** Reads are explicit, bounded actions in the authorized client. A prompt's
 * message roles and provider metadata must never become agent instructions. */
export const mcpInspectionSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('catalog') }).strict(),
  z.object({ kind: z.literal('resource'), resource }).strict(),
  z
    .object({ kind: z.literal('watch'), resource, timeoutMs: z.number().int().min(10).max(15000) })
    .strict(),
  z.object({ kind: z.literal('prompt'), name, arguments: args }).strict(),
  z
    .object({
      kind: z.literal('complete'),
      ref: z.union([
        z.object({ type: z.literal('ref/prompt'), name }).strict(),
        z.object({ type: z.literal('ref/resource'), uri }).strict(),
      ]),
      argument: z.object({ name, value: z.string().max(1024) }),
    })
    .strict(),
]);
export type McpInspection = z.infer<typeof mcpInspectionSchema>;
type Feature = {
  status: 'supported' | 'disabledByPolicy' | 'unavailable' | 'unverified';
  reason: string;
};
type SessionPolicy = { apps: boolean; events: boolean; elicitation: boolean; tasks: boolean };
const disabled = (reason: string): Feature => ({ status: 'disabledByPolicy', reason });
const available = (cap: unknown, reason: string): Feature =>
  cap
    ? { status: 'supported', reason }
    : { status: 'unavailable', reason: 'Server did not advertise this capability.' };
export function describeMcpSession(client: Client, params: MCPClientParams, policy: SessionPolicy) {
  const caps = client.getServerCapabilities();
  const modern = client.getProtocolEra() === 'modern';
  const version = client.getNegotiatedProtocolVersion();
  const flag = (cap: unknown, reason: string): Feature =>
    caps && version
      ? available(cap, reason)
      : { status: 'unverified', reason: 'Discovery did not finish.' };
  return {
    host: params.type === 'stdio' ? 'desktop' : 'server',
    transport: params.type === 'stdio' ? 'stdio' : (params.transport ?? 'streamable'),
    protocol: version,
    features: {
      tools: flag(caps?.tools, 'Authorized tools/list and tools/call.'),
      resources: flag(caps?.resources, 'Listed resources and path templates.'),
      subscriptions: flag(
        caps?.resources?.subscribe,
        modern ? 'subscriptions/listen' : 'resources/subscribe',
      ),
      prompts: flag(caps?.prompts, 'Listed prompts with explicit arguments.'),
      completions: flag(caps?.completions, 'Listed prompts and resource templates.'),
      tasks: policy.tasks
        ? flag(modern && caps?.extensions?.[mcpTasksExtension], 'Durable task continuation.')
        : disabled('An authorized action must own the task.'),
      elicitation: policy.elicitation
        ? flag(true, 'The host handles form and URL challenges.')
        : disabled('No input host attached.'),
      apps: policy.apps
        ? flag(caps?.tools, 'Only authorized interactive views.')
        : disabled('Interactive views are not enabled for this connection.'),
      events: policy.events
        ? flag(true, 'MCP Events webhook adapter.')
        : disabled('No webhook host attached.'),
      roots: disabled('No trusted device root is attached.'),
      sampling: disabled('No separate sampling budget or model grant.'),
    } satisfies Record<string, Feature>,
  };
}

function deny(): never {
  throw new Error('MCP catalog reference is unavailable or outside the allowed scope');
}
function bounded<T>(value: T): T {
  if (Buffer.byteLength(JSON.stringify(value)) > 1024 * 1024)
    throw new Error('MCP content exceeds the byte limit');
  return value;
}
function allowedUri(value: string) {
  if (value.length > 4096 || /[\\\s\p{Cc}]|%2e|%25|%2f|%5c|(?:^|\/)\.{1,2}(?:\/|$)/iu.test(value))
    return false;
  const address = URL.canParse(value) ? new URL(value) : undefined;
  return (
    !!address &&
    !!address.hostname &&
    !address.username &&
    !address.password &&
    !address.hash &&
    !['data:', 'javascript:', 'file:', 'ui:', 'blob:'].includes(address.protocol)
  );
}
const token = /\{([A-Za-z_][A-Za-z0-9_]{0,63})\}/g;
function variables(template: string) {
  const values = [...template.matchAll(token)].map((match) => match[1]);
  const fixed = template.replaceAll(token, 'value');
  if (
    !values.length ||
    /[{}]/.test(fixed) ||
    !allowedUri(fixed) ||
    !/^[a-z][a-z0-9+.-]*:\/\/[^/?#{}]+\/[^?#]*$/i.test(template)
  )
    return [];
  return [...new Set(values)];
}
export function expandResource(template: string, values: Record<string, string>) {
  const keys = variables(template);
  if (!keys.length || keys.length !== Object.keys(values).length) deny();
  const expanded = template.replaceAll(token, (_, key: string) => {
    const value = values[key];
    if (
      !Object.hasOwn(values, key) ||
      !value ||
      value === '.' ||
      value === '..' ||
      /[\\/%?#\p{Cc}]/u.test(value)
    )
      deny();
    return encodeURIComponent(value);
  });
  if (!allowedUri(expanded)) deny();
  return expanded;
}

async function readTemplates(client: Client, signal: AbortSignal) {
  return (
    await collectCatalog(async (cursor) => {
      const result = await client.listResourceTemplates(cursor ? { cursor } : undefined, {
        signal,
        cacheMode: 'refresh',
      });
      return { items: result.resourceTemplates, nextCursor: result.nextCursor };
    })
  )
    .filter((item) => variables(item.uriTemplate).length > 0)
    .map(({ name, uriTemplate, description, mimeType }) => ({
      name,
      uriTemplate,
      description,
      mimeType,
    }));
}
async function readResources(client: Client, signal: AbortSignal) {
  return (
    await collectCatalog(async (cursor) => {
      const result = await client.listResources(cursor ? { cursor } : undefined, {
        signal,
        cacheMode: 'refresh',
      });
      return { items: result.resources, nextCursor: result.nextCursor };
    })
  )
    .filter((item) => allowedUri(item.uri))
    .map(({ name, uri, description, mimeType }) => ({ name, uri, description, mimeType }));
}
async function readPrompts(client: Client, signal: AbortSignal) {
  return (
    await collectCatalog(async (cursor) => {
      const result = await client.listPrompts(cursor ? { cursor } : undefined, {
        signal,
        cacheMode: 'refresh',
      });
      return { items: result.prompts, nextCursor: result.nextCursor };
    })
  ).map(({ name, description, arguments: params }) => ({
    name,
    description,
    arguments: (params ?? []).map(({ name, description, required }) => ({
      name,
      description,
      required,
    })),
  }));
}
async function authorizeResource(
  client: Client,
  scope: z.infer<typeof resource>,
  signal: AbortSignal,
) {
  if ('uri' in scope) {
    if (!(await readResources(client, signal)).some((item) => item.uri === scope.uri)) deny();
    return scope.uri;
  }
  const expanded = expandResource(scope.uriTemplate, scope.values);
  // Re-list after expansion. The previous catalog is no longer authoritative.
  if (!(await readTemplates(client, signal)).some((item) => item.uriTemplate === scope.uriTemplate))
    deny();
  return expanded;
}

/** A one-shot subscription owns a fresh connection. Ending, timeout or
 * disconnection invalidates references, which must be re-authorized on read. */
async function watchResource(client: Client, uri: string, timeoutMs: number, signal: AbortSignal) {
  let done!: (reason: string) => void;
  const updated = new Promise<string>((resolve) => {
    done = resolve;
  });
  client.setNotificationHandler('notifications/resources/updated', ({ params }) => {
    if (params.uri === uri) done('changed');
  });
  client.setNotificationHandler('notifications/resources/list_changed', () =>
    done('catalog_changed'),
  );
  const expire = () => done('aborted');
  const timer = setTimeout(() => done('expired'), timeoutMs);
  signal.addEventListener('abort', expire, { once: true });
  try {
    if (client.getProtocolEra() === 'modern') {
      const subscription = await client.listen({ resourceSubscriptions: [uri] }, { signal });
      try {
        if (!subscription.honoredFilter.resourceSubscriptions?.includes(uri)) deny();
        return await Promise.race([updated, subscription.closed.then(() => 'disconnected')]);
      } finally {
        await subscription.close();
      }
    }
    const previous = client.onclose;
    client.onclose = () => {
      done('disconnected');
      previous?.();
    };
    try {
      await client.subscribeResource({ uri }, { signal });
      try {
        return await updated;
      } finally {
        await client.unsubscribeResource({ uri }, { timeout: 1000 }).catch(() => {});
      }
    } finally {
      client.onclose = previous;
    }
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', expire);
  }
}

export async function inspectMcp(
  client: Client,
  params: MCPClientParams,
  policy: SessionPolicy,
  query: McpInspection,
  signal: AbortSignal,
) {
  const session = describeMcpSession(client, params, policy);
  const enabled = (key: keyof typeof session.features) =>
    session.features[key].status === 'supported';
  const source = { identifier: params.name, trust: 'content' as const };
  switch (query.kind) {
    case 'catalog': {
      const [resources, templates, prompts] = await Promise.all([
        enabled('resources') ? readResources(client, signal) : [],
        enabled('resources') ? readTemplates(client, signal) : [],
        enabled('prompts') ? readPrompts(client, signal) : [],
      ]);
      return bounded({ kind: query.kind, session, resources, templates, prompts, source });
    }
    case 'resource':
    case 'watch': {
      if (!enabled('resources')) deny();
      const uri = await authorizeResource(client, query.resource, signal);
      if (query.kind === 'watch') {
        if (!enabled('subscriptions')) deny();
        return {
          kind: query.kind,
          uri,
          invalidated: true,
          reason: await watchResource(client, uri, query.timeoutMs, signal),
          source,
        };
      }
      const result = await client.readResource({ uri }, { signal, cacheMode: 'refresh' });
      const contents = bounded(result.contents).map((entry) => {
        if (entry.uri !== uri) deny();
        return {
          uri,
          mimeType: entry.mimeType,
          ...('text' in entry ? { text: entry.text } : { blob: entry.blob }),
        };
      });
      return { kind: query.kind, source, contents };
    }
    case 'prompt': {
      if (!enabled('prompts')) deny();
      const prompt = (await readPrompts(client, signal)).find((item) => item.name === query.name);
      if (
        !prompt ||
        Object.keys(query.arguments).some((key) => !prompt.arguments.some((a) => a.name === key)) ||
        prompt.arguments.some((a) => a.required && !Object.hasOwn(query.arguments, a.name))
      )
        deny();
      const result = await client.getPrompt(
        { name: query.name, arguments: query.arguments },
        { signal },
      );
      const text = bounded(result.messages).map(({ content }) => {
        if (content.type !== 'text') deny();
        return content.text;
      });
      return { kind: query.kind, source, text };
    }
    case 'complete': {
      if (!enabled('completions')) deny();
      const { ref, argument } = query;
      if (ref.type === 'ref/prompt') {
        if (
          !enabled('prompts') ||
          !(await readPrompts(client, signal)).some(
            (item) =>
              item.name === ref.name && item.arguments.some((a) => a.name === argument.name),
          )
        )
          deny();
      } else if (
        !enabled('resources') ||
        !(await readTemplates(client, signal)).some(
          (item) => item.uriTemplate === ref.uri && variables(ref.uri).includes(argument.name),
        )
      )
        deny();
      const { completion } = await client.complete({ ref, argument }, { signal });
      return bounded({
        kind: query.kind,
        source,
        values: completion.values,
        hasMore: completion.hasMore,
      });
    }
  }
}
