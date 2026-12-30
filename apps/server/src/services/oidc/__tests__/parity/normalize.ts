import { decodeJwt, decodeProtectedHeader } from 'jose';

import type { Exchange } from './browser';

const JWT = /eyJ[\w-]+\.eyJ[\w-]+\.[\w-]+/g;
const RANDOM: [RegExp, string][] = [
  [/\b[\da-f]{24}:[\da-f]{32}:[\da-f]+\b/g, 'encrypted'],
  // Client secrets and ids carry a prefix, so they come before the bare tokens.
  [/\blcs_[\w-]{43}/g, 'secret'],
  [/\blc[ad]_[\w-]{24}/g, 'client'],
  [/\b[\da-f]{48}\b/g, 'xsrf'],
  // A `jti` is a UUID in Node, and random letters in Go.
  [/\b[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\b/g, 'id'],
  [/\b[2-7A-Z]{26}\b/g, 'id'],
  [/(?<![\w-])[\w-]{43}(?![\w-])/g, 'id'],
  [/(?<![\w-])[\w-]{27}(?![\w-])/g, 'signature'],
  [/\b[BCDFGHJKLMNPQRSTVWXZ]{4}-?[BCDFGHJKLMNPQRSTVWXZ]{4}\b/g, 'code'],
  [/\b[bcdfghjklmnpqrstvwxz]{4}-[bcdfghjklmnpqrstvwxz]{4}\b/g, 'code'],
];
const HTTP_DATE = /[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT/g;
const ISO_DATE = /\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z/g;
const CLOCK_SLACK_SECONDS = 20;
/** The shortest tokens live for half a minute, which is no whole number of minutes. */
const SHORT_TOKEN_SECONDS = 30;

/**
 * Replaces what differs between two runs of the same steps: random values become labels numbered
 * by first appearance, so a value used twice is still recognisable as the same one, and points in
 * time become their distance from now.
 */
export class Normalizer {
  private readonly labels = new Map<string, string>();
  private readonly counters = new Map<string, number>();

  private label(kind: string, value: string) {
    const known = this.labels.get(value);
    if (known) return known;
    const count = (this.counters.get(kind) ?? 0) + 1;
    this.counters.set(kind, count);
    const label = `<${kind} ${count}>`;
    this.labels.set(value, label);
    return label;
  }

  private time(seconds: number) {
    // The time that clears a cookie is a fixed value, not a distance from now.
    if (seconds === 0) return seconds;
    const distance = seconds - Date.now() / 1000;
    const rounded = Math.round(distance / 60) * 60;
    // It is signed right before, so what little time went by only makes it shorter.
    if (distance > CLOCK_SLACK_SECONDS && distance <= SHORT_TOKEN_SECONDS)
      return `<now+${SHORT_TOKEN_SECONDS}>`;
    return Math.abs(distance - rounded) <= CLOCK_SLACK_SECONDS ? `<now+${rounded}>` : seconds;
  }

  private text(value: string): string {
    let result = value
      // An authorization that starts over may name its parameters in another order.
      .replace(/(?<=\/oidc\/auth\?)\S+$/, (query) => query.split('&').sort().join('&'))
      .replaceAll(HTTP_DATE, (date) => {
        const seconds = Date.parse(date) / 1000;
        return seconds === 0 ? date : String(this.time(seconds));
      })
      .replaceAll(ISO_DATE, (date) => String(this.time(Date.parse(date) / 1000)))
      .replaceAll(JWT, (token) =>
        JSON.stringify(
          this.apply({ header: decodeProtectedHeader(token), payload: decodeJwt(token) }),
        ),
      );
    for (const [pattern, kind] of RANDOM)
      result = result.replaceAll(pattern, (match) => this.label(kind, match));
    return result;
  }

  /** A session is keyed by client. Every other key is a name, whatever its length. */
  private key(name: string) {
    return /^lc[ad]_[\w-]{24}$/.test(name) ? this.label('client', name) : name;
  }

  /** Rows come back in any order, so they are sorted by what they say without random values. */
  rows(state: Record<string, Record<string, unknown>[]>) {
    const shape = (row: unknown) =>
      JSON.stringify(new Normalizer().apply(row)).replaceAll(/ \d+>/g, '>');
    return Object.fromEntries(
      Object.entries(state).map(([table, rows]) => [
        table,
        rows
          .map((row) => [shape(row), row] as const)
          .sort(([a], [b]) => (a < b ? -1 : 1))
          .map(([, row]) => this.apply(row)),
      ]),
    );
  }

  exchange(value: Exchange) {
    const exchange = this.apply(value) as Exchange;
    // The order of cookie attributes has no meaning, and Node can repeat one.
    exchange.setCookie = exchange.setCookie.map((cookie) => {
      const [pair, ...attributes] = cookie.split('; ');
      return [pair, ...new Set(attributes.sort())].join('; ');
    });
    return exchange;
  }

  apply(value: unknown): unknown {
    if (typeof value === 'string') return this.text(value);
    if (typeof value === 'number' && value > 1_500_000_000 && value < 6_000_000_000)
      return this.time(value);
    if (typeof value === 'number' && value > 1_500_000_000_000) return this.time(value / 1000);
    if (value instanceof Date) return this.time(value.getTime() / 1000);
    if (Array.isArray(value)) return value.map((it) => this.apply(it));
    if (value && typeof value === 'object')
      return Object.fromEntries(
        Object.entries(value)
          .sort(([a], [b]) => (a < b ? -1 : 1))
          .map(([key, it]) => [
            this.key(key),
            // The library can leave empty items in the scopes of a grant.
            key === 'scope' && typeof it === 'string'
              ? it.split(' ').filter(Boolean).join(' ')
              : this.apply(it),
          ]),
      );
    return value;
  }
}
