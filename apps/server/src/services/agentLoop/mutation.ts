import { sha256 } from './state';

export type Change = { kind: string; id: string; digest: string; finish?: boolean };
export function change(kind: string, id: string, ...payload: unknown[]): Change {
  return {
    kind,
    id,
    digest: sha256(
      JSON.stringify(payload, (_key, v) => (typeof v === 'bigint' ? v.toString() : v)),
    ),
  };
}
