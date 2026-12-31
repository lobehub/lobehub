import type { QueryConfig } from 'pg';
import { Client } from 'pg';

/** Names every parameterized query, so Postgres prepares it once per connection. */
export class NamedQueryClient extends Client {
  prepare(text: string, values: unknown[]): QueryConfig {
    return { name: text.slice(0, 63), text, values };
  }
}
