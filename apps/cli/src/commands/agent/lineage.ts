import type { Command } from 'commander';
import pc from 'picocolors';

import { getTrpcClient } from '../../api/client';
import { outputJson } from '../../utils/format';
import { log } from '../../utils/logger';

interface LineageNode {
  available: boolean;
  id: string;
  name: string | null;
  title: string | null;
}

const describeNode = (node: LineageNode) => {
  if (!node.available) return `${node.id} ${pc.dim('(deleted, or not visible to you)')}`;
  return `${pc.bold(node.name?.trim() || node.title?.trim() || 'Untitled')} ${pc.dim(`(${node.id})`)}`;
};

export function registerAgentLineageCommand(agent: Command) {
  agent
    .command('lineage [agentId]')
    .description(
      'Show who created an agent, up to the person at the start, and the agents it created. Inside an agent run it defaults to the running agent itself',
    )
    .option('--json [fields]', 'Output JSON, optionally specify fields (comma-separated)')
    .action(async (agentIdArg: string | undefined, options: { json?: string | boolean }) => {
      const agentId = agentIdArg || process.env.LOBEHUB_AGENT_ID?.trim();
      if (!agentId) {
        log.error('Pass an <agentId>: this shell is not running inside an agent.');
        process.exit(1);
        return;
      }

      const client = await getTrpcClient();
      const lineage = await client.agent.getAgentLineage.query({ agentId });
      if (!lineage) {
        log.error(`Agent not found: ${agentId}`);
        process.exit(1);
        return;
      }

      if (options.json !== undefined) {
        outputJson(lineage, typeof options.json === 'string' ? options.json : undefined);
        return;
      }

      const { ancestors, children, createdIn, user } = lineage;
      const person = `${pc.bold(user.name || user.id)} ${pc.dim('(person)')}`;

      // Top of the chain first, each agent indented under its creator.
      const chain = [person, ...[...ancestors].reverse().map(describeNode)];
      for (const [depth, line] of [...chain, describeNode(lineage.agent)].entries())
        console.log(`${depth === 0 ? '' : `${'   '.repeat(depth - 1)}└─ `}${line}`);

      if (createdIn) {
        const topic = createdIn.topicId ? ` · topic ${createdIn.topicId}` : '';
        console.log(pc.dim(`\nCreated in run ${createdIn.operationId}${topic}`));
      } else if (ancestors.length === 0) {
        console.log(pc.dim('\nNo creating agent on record.'));
      }

      if (children.length > 0) {
        console.log(`\nCreated ${children.length} agent(s):`);
        for (const child of children) console.log(`  - ${describeNode(child)}`);
      }
    });
}
