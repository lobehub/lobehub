/** One exchange with the main service, as a client sees it. */
export interface Exchange {
  body: unknown;
  headers: Record<string, string>;
  request: string;
  setCookie: string[];
  status: number;
}

/** Stands for the web app's own sign-in. */
export const USER_COOKIE = 'test_user';

interface StoredCookie {
  expires?: number;
  path: string;
  value: string;
}

/** Response headers that carry protocol meaning. The rest depends on the HTTP stack. */
const COMPARED_HEADERS = [
  'access-control-allow-headers',
  'access-control-allow-methods',
  'access-control-allow-origin',
  'access-control-expose-headers',
  'access-control-max-age',
  'cache-control',
  'content-type',
  'location',
  'vary',
  'www-authenticate',
];

export interface RequestOptions {
  form?: [string, string][] | Record<string, string>;
  headers?: Record<string, string>;
  json?: unknown;
  method?: string;
  /** A body sent as it is; set its type through `headers`. */
  raw?: string;
  /** Aborted when the user closes the page before it has loaded. */
  signal?: AbortSignal;
}

/** A browser or an API client: keeps cookies, never follows redirects, records every exchange. */
export class Browser {
  readonly cookies = new Map<string, StoredCookie>();

  /**
   * @param route the origin that answers the next request, so one flow can move between services
   * @param userId the account signed in to the web app; `undefined` is signed out
   * @param log where every exchange is recorded; browsers of one scenario share it
   */
  constructor(
    private readonly route: () => string,
    public userId: string | undefined,
    private readonly log: Exchange[],
  ) {}

  private cookieHeader(path: string) {
    const now = Date.now();
    return [...this.cookies]
      .filter(([, it]) => (it.expires ?? Infinity) > now)
      .filter(
        ([, it]) =>
          it.path === '/' ||
          path === it.path ||
          path.startsWith(it.path.endsWith('/') ? it.path : `${it.path}/`),
      )
      .map(([name, it]) => `${name}=${it.value}`)
      .join('; ');
  }

  private store(setCookie: string) {
    const [pair, ...attributes] = setCookie.split(';').map((part) => part.trim());
    const separator = pair.indexOf('=');
    const cookie: StoredCookie = { path: '/', value: pair.slice(separator + 1) };
    for (const attribute of attributes) {
      const [key, value] = attribute.split(/=(.*)/s);
      if (key.toLowerCase() === 'path') cookie.path = value;
      if (key.toLowerCase() === 'expires') cookie.expires = Date.parse(value);
    }
    this.cookies.set(pair.slice(0, separator), cookie);
  }

  async send(target: string, options: RequestOptions = {}): Promise<Exchange> {
    const origin = this.route();
    // A redirect names the public origin, which nothing listens on here.
    const url = new URL(target, origin);
    const headers = new Headers(options.headers);
    const cookie = [this.cookieHeader(url.pathname), this.userId && `${USER_COOKIE}=${this.userId}`]
      .filter(Boolean)
      .join('; ');
    if (cookie) headers.set('cookie', cookie);

    let body: string | undefined = options.raw;
    if (options.form) {
      body = new URLSearchParams(options.form).toString();
      headers.set('content-type', 'application/x-www-form-urlencoded');
    }
    if (options.json !== undefined) {
      body = JSON.stringify(options.json);
      headers.set('content-type', 'application/json');
    }

    const method = options.method ?? (body === undefined ? 'GET' : 'POST');
    const response = await fetch(new URL(`${url.pathname}${url.search}`, origin), {
      body,
      headers,
      method,
      redirect: 'manual',
      signal: options.signal,
    });
    const setCookie = response.headers.getSetCookie();
    for (const it of setCookie) this.store(it);

    const text = await response.text();
    const json = response.headers.get('content-type')?.includes('json');
    const exchange: Exchange = {
      body: json && text ? JSON.parse(text) : text,
      headers: Object.fromEntries(
        COMPARED_HEADERS.flatMap((name) => {
          const value = response.headers.get(name);
          return value === null ? [] : [[name, value]];
        }),
      ),
      request: `${method} ${url.pathname}${url.search}`,
      setCookie,
      status: response.status,
    };
    this.log.push(exchange);
    return exchange;
  }

  /** Follows the redirect of an exchange. */
  follow(exchange: Exchange, options?: RequestOptions) {
    const { location } = exchange.headers;
    if (!location) throw new Error(`${exchange.request} did not redirect: ${exchange.status}`);
    return this.send(location, options);
  }

  /** Submits the hidden fields of the page's first form. */
  submitForm(exchange: Exchange, extra: Record<string, string> = {}) {
    const html = String(exchange.body);
    const action = /action="([^"]+)"/.exec(html)?.[1];
    if (!action) throw new Error(`${exchange.request} has no form: ${exchange.status} ${html}`);
    const fields = [...html.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)"/g)].map(
      ([, name, value]) => [name, value] as [string, string],
    );
    return this.send(action.replaceAll('&amp;', '&'), {
      form: [...fields, ...Object.entries(extra)],
    });
  }
}
