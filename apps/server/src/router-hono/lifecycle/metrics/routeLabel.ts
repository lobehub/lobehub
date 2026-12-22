/**
 * The `route` label of the HTTP metrics: a bounded name for the code that served a request.
 *
 * A request is matched against the server's route templates (its file routes and mounted apps)
 * the way the file router matches them: static segments first, then
 * `[param]`, then `[...catchAll]`, then `[[...optionalCatchAll]]`. The label is the template
 * (`/webapi/chat/[provider]`, `/trpc/lambda/[trpc]`, `/api/agent/[[...route]]`), never the path,
 * so a request can only ever produce one of the templates or a fixed group:
 * - `static`: a file name with an extension (public assets);
 * - `page`: any other GET or HEAD, i.e. the SPA and page URLs;
 * - `other`: anything else, such as an unknown API path or a POST to a page URL.
 *
 * tRPC requests are labelled by top-level router, the shared format across services with the
 * endpoint as prefix: `/trpc/lambda/message.*` when every procedure of the (batched) call belongs
 * to one router, `/trpc/lambda/*` when a batch spans routers, and `other` when a name is not a
 * known router (`trpcRouters.ts`) or the path is not a canonical procedure list. Procedures are
 * not labels: Cloud has hundreds, and the names in the path are client-chosen.
 */
export const ROUTE_GROUPS = {
  other: 'other',
  page: 'page',
  static: 'static',
} as const;

type SegmentKind = 'catchAll' | 'dynamic' | 'optionalCatchAll';

interface Node {
  catchAll?: string;
  dynamic?: Node;
  /** Template served when the path ends here. */
  end?: string;
  optionalCatchAll?: string;
  static: Map<string, Node>;
}

const createNode = (): Node => ({ static: new Map() });

const kindOf = (segment: string): SegmentKind | undefined => {
  if (segment.startsWith('[[...') && segment.endsWith(']]')) return 'optionalCatchAll';
  if (segment.startsWith('[...') && segment.endsWith(']')) return 'catchAll';
  if (segment.startsWith('[') && segment.endsWith(']')) return 'dynamic';
  return undefined;
};

const splitPath = (pathname: string) => pathname.split('/').filter(Boolean);

const insert = (root: Node, template: string) => {
  let node = root;
  for (const segment of splitPath(template)) {
    const kind = kindOf(segment);
    if (kind === 'catchAll') {
      node.catchAll ??= template;
      return;
    }
    if (kind === 'optionalCatchAll') {
      node.optionalCatchAll ??= template;
      return;
    }
    if (kind === 'dynamic') {
      node = node.dynamic ??= createNode();
      continue;
    }
    let child = node.static.get(segment);
    if (!child) {
      child = createNode();
      node.static.set(segment, child);
    }
    node = child;
  }
  node.end ??= template;
};

const match = (node: Node, segments: string[], index: number): string | undefined => {
  if (index === segments.length) return node.end ?? node.optionalCatchAll;
  const child = node.static.get(segments[index]);
  const fromStatic = child && match(child, segments, index + 1);
  if (fromStatic) return fromStatic;
  const fromDynamic = node.dynamic && match(node.dynamic, segments, index + 1);
  if (fromDynamic) return fromDynamic;
  return node.catchAll ?? node.optionalCatchAll;
};

const READ_METHODS = new Set(['GET', 'HEAD']);
const FILE_NAME = /\.[\da-z]{1,12}$/i;

export type RouteClassifier = (method: string | undefined, url: string | undefined) => string;

const TRPC_PREFIX = '/trpc/';
const PROCEDURE_PATH = /^\w+(?:\.\w+)+$/;

const decode = (value: string) => {
  try {
    return decodeURIComponent(value);
  } catch {
    return undefined;
  }
};

/**
 * `/trpc/<endpoint>/<router>.<procedure>[,<router>.<procedure>...]`: the endpoint and router label,
 * `other` for an unknown router or a malformed path, `undefined` for an unknown endpoint.
 */
const trpcLabel = (pathname: string, endpoints: Map<string, Set<string>>) => {
  const rest = pathname.slice(TRPC_PREFIX.length);
  const slash = rest.indexOf('/');
  const endpoint = slash === -1 ? rest : rest.slice(0, slash);
  const routers = endpoints.get(endpoint);
  if (!routers) return undefined;

  const procedures = slash === -1 ? undefined : decode(rest.slice(slash + 1));
  if (!procedures) return ROUTE_GROUPS.other;
  let router: string | undefined;
  for (const procedure of procedures.split(',')) {
    if (!PROCEDURE_PATH.test(procedure)) return ROUTE_GROUPS.other;
    const name = procedure.slice(0, procedure.indexOf('.'));
    if (!routers.has(name)) return ROUTE_GROUPS.other;
    if (router === undefined) router = name;
    else if (router !== name) return `${TRPC_PREFIX}${endpoint}/*`;
  }
  return `${TRPC_PREFIX}${endpoint}/${router}.*`;
};

export interface RouteClassifierOptions {
  /** Top-level routers by tRPC endpoint, see `topLevelRouters`. */
  trpcRouters?: Record<string, readonly string[]>;
}

/** Builds the classifier from route templates such as `/webapi/chat/[provider]`. */
export const createRouteClassifier = (
  templates: Iterable<string>,
  { trpcRouters = {} }: RouteClassifierOptions = {},
): RouteClassifier => {
  const endpoints = new Map(
    Object.entries(trpcRouters).map(([endpoint, routers]) => [endpoint, new Set(routers)]),
  );
  const root = createNode();
  for (const template of templates) {
    // `/_not-found`, `/_global-error` and the like are never requested by path.
    if (template.startsWith('/_')) continue;
    insert(root, template);
  }

  return (method, url) => {
    const pathname = (url ?? '/').split('?', 1)[0];
    if (pathname.startsWith(TRPC_PREFIX)) {
      const label = trpcLabel(pathname, endpoints);
      if (label) return label;
    }
    const segments = splitPath(pathname);
    const template = match(root, segments, 0);
    if (template) return template;
    if (!READ_METHODS.has(method ?? 'GET')) return ROUTE_GROUPS.other;
    return FILE_NAME.test(segments.at(-1) ?? '') ? ROUTE_GROUPS.static : ROUTE_GROUPS.page;
  };
};

/** Procedures a stall log line names per request; a batch can hold dozens. */
const PROCEDURE_LOG_LIMIT = 3;

/**
 * Reads the procedure names of a tRPC request for the event loop stall log, which can name them
 * because it is a log line, not a label. Only names that pass the same checks as the label
 * (canonical `<router>.<procedure>` of a known router) are returned, at most
 * {@link PROCEDURE_LOG_LIMIT} plus a `+N` marker; `undefined` when it is not a tRPC request.
 */
export const createTrpcProcedureReader = ({ trpcRouters = {} }: RouteClassifierOptions = {}) => {
  const endpoints = new Map(
    Object.entries(trpcRouters).map(([endpoint, routers]) => [endpoint, new Set(routers)]),
  );
  return (url: string | undefined): string[] | undefined => {
    const pathname = (url ?? '/').split('?', 1)[0];
    if (!pathname.startsWith(TRPC_PREFIX)) return undefined;
    const rest = pathname.slice(TRPC_PREFIX.length);
    const slash = rest.indexOf('/');
    const routers = endpoints.get(slash === -1 ? rest : rest.slice(0, slash));
    if (!routers || slash === -1) return undefined;
    const procedures = decode(rest.slice(slash + 1))?.split(',') ?? [];
    const known = procedures.filter(
      (procedure) =>
        PROCEDURE_PATH.test(procedure) && routers.has(procedure.slice(0, procedure.indexOf('.'))),
    );
    if (!known.length) return undefined;
    const shown = known.slice(0, PROCEDURE_LOG_LIMIT);
    return known.length > shown.length ? [...shown, `+${known.length - shown.length}`] : shown;
  };
};
