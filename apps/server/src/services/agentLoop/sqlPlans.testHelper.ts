import type { Pool, PoolClient } from 'pg';

type Node = {
  'Node Type': string;
  'Relation Name'?: string;
  'Index Name'?: string;
  'Actual Rows': number;
  'Actual Loops': number;
  'Rows Removed by Filter'?: number;
  'Rows Removed by Index Recheck'?: number;
  'Shared Hit Blocks': number;
  'Shared Read Blocks': number;
  'Plans'?: Node[];
};

// Separate diagnostic mode. EXPLAIN changes wire volumes and timings.
// Never retain query text, parameter values, identifiers or filter expressions.
export async function attachPlans(client: PoolClient, pool: Pool) {
  await client.query(`
   LOAD 'auto_explain';
   SET auto_explain.log_analyze=on;
   SET auto_explain.log_buffers=on;
   SET auto_explain.log_timing=off;
   SET auto_explain.log_format='json';
   SET auto_explain.log_level='notice';
   SET auto_explain.log_parameter_max_length=0;
  `);
  let active = false;
  const data = new Map<object, ReturnType<typeof emptyReport>>();
  function emptyReport() {
    return {
      ms: 0,
      queries: 0,
      blocks: 0,
      maxScan: 0,
      heavy: [] as Array<[number, string, number, number]>,
      scans: 0,
      filtered: 0,
      seq: new Set<string>(),
      indexes: new Set<string>(),
    };
  }
  let current: object | undefined;
  let failed = false;
  client.on('notice', ({ message }) => {
    if (!current || !active || !message?.startsWith('duration:')) return;
    try {
      const plan = JSON.parse(message.slice(message.indexOf('{'))).Plan as Node;
      const bucket = data.get(current) ?? emptyReport();
      data.set(current, bucket);
      bucket.ms += Number(message.split(' ')[1]);
      bucket.queries++;
      bucket.blocks += plan['Shared Hit Blocks'] + plan['Shared Read Blocks'];
      function visit(node: Node) {
        if (node['Actual Loops'] && (node['Relation Name'] || node['Index Name'])) {
          const loops = node['Actual Loops'];
          const filtered =
            loops *
            ((node['Rows Removed by Filter'] ?? 0) + (node['Rows Removed by Index Recheck'] ?? 0));
          const rows = node['Actual Rows'] * loops + filtered;
          if (rows > 8)
            bucket.heavy.push([
              bucket.queries,
              node['Index Name'] ?? node['Relation Name']!,
              rows,
              filtered,
            ]);
          bucket.scans += rows;
          bucket.maxScan = Math.max(bucket.maxScan, rows);
          bucket.filtered += filtered;
          if (node['Node Type'] === 'Seq Scan') bucket.seq.add(node['Relation Name']!);
          if (node['Index Name']) bucket.indexes.add(node['Index Name']);
        }
        node.Plans?.forEach(visit);
      }
      visit(plan);
    } catch {
      failed = true;
    }
  });
  return {
    phase(key?: object) {
      current = key;
    },
    async enabled(value: boolean) {
      if (active === value) return;
      await pool.query(
        value ? 'SET auto_explain.log_min_duration=0' : 'SET auto_explain.log_min_duration=-1',
      );
      active = value;
    },
    report(tags: Record<string, number | string>, phases: Record<string, object>) {
      if (failed || !data.size) throw new Error('Missing or invalid PostgreSQL plans');
      const stats = Object.fromEntries(
        Object.entries(phases)
          .filter(([, key]) => data.has(key))
          .map(([phase, key]) => {
            const b = data.get(key)!;
            return [phase, { ...b, seq: [...b.seq], indexes: [...b.indexes] }];
          }),
      );
      console.info('LOOP_PLAN_SAMPLE', JSON.stringify({ ...tags, stats }));
      data.clear();
    },
  };
}
