import { register } from '@lobechat/observability-otel/node';

import { startLoopOutbox } from '@/server/services/agentLoop/outbox';
import { startTurnScan } from '@/server/services/agentLoop/turn/scan';

import { version } from '../../../../package.json';
import { installFetchDataCache } from '../utils/fetchDataCache';

type Env = Record<string, string | undefined>;

const runInBackground = (label: string, work: () => Promise<unknown>) => {
  void work().catch((error: unknown) => {
    console.error(`[bootstrap] ${label} failed:`, error);
  });
};

export const bootstrapServer = async (
  env: Env = process.env,
  { registerTelemetry }: { registerTelemetry?: () => Promise<void> } = {},
) => {
  installFetchDataCache();

  const isDev = env.NODE_ENV !== 'production';
  if (isDev) await import('@/libs/debug-file-logger');

  // Hosted deployments reconcile bot connections from a cron job; restarting them in every
  // replica would redo that work on each rollout.
  const isHosted = !!env.DEPLOY_PLATFORM;
  if (env.DATABASE_URL && !isHosted && (!isDev || env.ENABLE_BOT_IN_DEV === '1')) {
    runInBackground('starting the bot gateway', async () => {
      const { GatewayService } = await import('@/server/services/gateway');
      await new GatewayService().ensureRunning();
    });
  }

  if (env.DATABASE_URL && env.LOOP_DEPLOYMENT_ID) {
    runInBackground('recovering pending agent turns', () => startLoopOutbox(env));
    runInBackground('scanning running agent turns', () => startTurnScan(env));
  }

  // The in-process job driver forgets its running set on restart.
  if (env.DATABASE_URL) {
    runInBackground('resuming agent-transfer jobs', async () => {
      const [{ getServerDB }, { resumePendingAgentTransferJobs }] = await Promise.all([
        import('@lobechat/database'),
        import('@/business/server/agent-transfer/jobRunner'),
      ]);
      await resumePendingAgentTransferJobs(await getServerDB());
    });
  }

  if (isDev && !env.ENABLE_TELEMETRY_IN_DEV) return;
  if (!env.ENABLE_TELEMETRY) return;

  if (registerTelemetry) return registerTelemetry();

  register({ version });
};
