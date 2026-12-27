export interface RetirePinsQueryClient {
  query: <T = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  release?: () => void;
}

export interface RetirePinsPool {
  connect: () => Promise<RetirePinsQueryClient>;
}

export interface RetirePinsProgress {
  deviceChoices: number;
  pins: number;
}

const FIRST_CURSOR = '00000000-0000-0000-0000-000000000000';

export const SELECT_PINNED_BINDINGS = `
  SELECT id
  FROM agent_account_bindings
  WHERE role = 'pinned' AND id > $1::uuid
  ORDER BY id
  LIMIT $2
  FOR UPDATE
`;

const HAND_DOWN_TO_DEVICES = `
  INSERT INTO agent_device_account_bindings (agent_id, user_id, workspace_id, device_id, account_id)
  SELECT b.agent_id, b.user_id, b.workspace_id, l.device_id, b.account_id
  FROM agent_account_bindings AS b
  INNER JOIN agent_provider_account_logins AS l ON l.account_id = b.account_id
  WHERE b.id = ANY($1::uuid[]) AND b.role = 'pinned'
  ON CONFLICT (agent_id, device_id) DO NOTHING
  RETURNING id
`;

const COUNT_HAND_DOWN = `
  SELECT count(*)::int AS count
  FROM agent_account_bindings AS b
  INNER JOIN agent_provider_account_logins AS l ON l.account_id = b.account_id
  WHERE b.id = ANY($1::uuid[])
    AND b.role = 'pinned'
    AND NOT EXISTS (
      SELECT 1 FROM agent_device_account_bindings AS c
      WHERE c.agent_id = b.agent_id AND c.device_id = l.device_id
    )
`;

const DEMOTE_TO_POOL = `
  UPDATE agent_account_bindings
  SET role = 'pool', updated_at = NOW()
  WHERE id = ANY($1::uuid[]) AND role = 'pinned'
`;

export const retireAgentAccountPins = async (
  pool: RetirePinsPool,
  options: { apply: boolean; batchSize: number; onBatch?: (p: RetirePinsProgress) => void },
): Promise<RetirePinsProgress> => {
  const progress: RetirePinsProgress = { deviceChoices: 0, pins: 0 };
  let cursor = FIRST_CURSOR;

  while (true) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const { rows } = await client.query<{ id: string }>(SELECT_PINNED_BINDINGS, [
        cursor,
        options.batchSize,
      ]);
      const ids = rows.map((row) => row.id);
      if (ids.length === 0) {
        await client.query('COMMIT');
        return progress;
      }

      if (options.apply) {
        const handedDown = await client.query(HAND_DOWN_TO_DEVICES, [ids]);
        await client.query(DEMOTE_TO_POOL, [ids]);
        progress.deviceChoices += handedDown.rows.length;
      } else {
        const counted = await client.query<{ count: number }>(COUNT_HAND_DOWN, [ids]);
        progress.deviceChoices += Number(counted.rows[0]?.count ?? 0);
      }
      await client.query('COMMIT');

      progress.pins += ids.length;
      cursor = ids.at(-1)!;
      options.onBatch?.(progress);
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release?.();
    }
  }
};
