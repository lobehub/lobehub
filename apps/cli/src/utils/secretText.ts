import { MASKED_ENV } from '@lobechat/device-control/run-credentials';

const MARKER = '[redacted]';
/** Shorter values match ordinary text, so masking them would garble every reply. */
const MIN_LENGTH = 6;
/** Names the account a secret belongs to, not the secret: often an ordinary word. */
const PUBLIC_NAME = /(?:^|_)(?:USERNAME|CLIENT_ID|TENANT_ID)$/;

/** The values a run's env marks as secret (`runCredentialSpawnEnv`). */
export const secretValuesOf = (env: Record<string, string | undefined>): string[] =>
  (env[MASKED_ENV] ?? '')
    .split(',')
    .flatMap((name) => (PUBLIC_NAME.test(name) ? [] : env[name] || []));

/** Finds secrets in text that may arrive in pieces. */
export class SecretText {
  private readonly longest: number;
  private readonly values: string[];

  constructor(values: string[]) {
    // Values also appear escaped, inside a tool call's JSON arguments. Longest first, so a value
    // that starts with another is replaced whole.
    this.values = [
      ...new Set(values.flatMap((value) => [value, JSON.stringify(value).slice(1, -1)])),
    ]
      .filter((value) => value.length >= MIN_LENGTH)
      .sort((a, b) => b.length - a.length);
    this.longest = this.values[0]?.length ?? 0;
  }

  /** Text nothing follows. More than half of a value at its end already gives the secret away. */
  mask(text: string): string {
    const { held, ready } = this.scan(text);
    if (!held) return ready;
    if (this.values.some((value) => value.startsWith(held) && held.length * 2 > value.length))
      return ready + MARKER;
    // Not a secret after all, but it can still hold a whole shorter one.
    return ready + this.replace(held);
  }

  private replace(text: string) {
    let result = text;
    for (const value of this.values) result = result.replaceAll(value, MARKER);
    return result;
  }

  /** Replaces whole secrets, and holds back an end of `text` that a longer one may start with. */
  scan(text: string): { held: string; ready: string } {
    let ready = '';
    let index = 0;
    while (index < text.length) {
      const next = this.values.reduce((nearest, value) => {
        const found = text.indexOf(value, index);
        return found !== -1 && found < nearest ? found : nearest;
      }, text.length);
      // Only the end of the text can be the start of something longer than what is there.
      for (let at = Math.max(index, text.length - this.longest + 1); at <= next; at++) {
        const rest = text.slice(at);
        if (rest && this.values.some((value) => value !== rest && value.startsWith(rest)))
          return { held: rest, ready: ready + text.slice(index, at) };
      }
      if (next === text.length) return { held: '', ready: ready + text.slice(index) };
      const match = this.values.find((value) => text.startsWith(value, next))!;
      ready += text.slice(index, next) + MARKER;
      index = next + match.length;
    }
    return { held: '', ready };
  }
}
