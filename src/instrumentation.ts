export async function register() {
  // In local development, write debug logs to logs/server.log
  if (process.env.NODE_ENV !== 'production' && process.env.NEXT_RUNTIME === 'nodejs') {
    await import('./libs/debug-file-logger');
  }

  // Auto-start GatewayManager on server start for non-Vercel environments (Docker, local).
  // Persistent bots need reconnection after restart.
  // On Vercel, the cron job at /api/agent/gateway handles this reliably instead.
  // In local dev, opt-in via ENABLE_BOT_IN_DEV to avoid clobbering a shared bot binding.
  const isDev = process.env.NODE_ENV !== 'production';
  if (
    process.env.NEXT_RUNTIME === 'nodejs' &&
    process.env.DATABASE_URL &&
    !process.env.VERCEL_ENV &&
    (!isDev || process.env.ENABLE_BOT_IN_DEV === '1')
  ) {
    const { GatewayService } = await import('@/server/services/gateway');
    const service = new GatewayService();
    service.ensureRunning().catch((err) => {
      console.error('[Instrumentation] Failed to auto-start GatewayManager:', err);
    });
  }

  // Resume agent-transfer history backfills interrupted by a restart. The
  // default in-process job driver loses its in-memory running set on restart,
  // so re-arm every pending job at boot. Serverless (Vercel) deployments use
  // a durable-queue driver instead and don't need this hook.
  if (
    process.env.NEXT_RUNTIME === 'nodejs' &&
    process.env.DATABASE_URL &&
    !process.env.VERCEL_ENV
  ) {
    void (async () => {
      const [{ getServerDB }, { resumePendingAgentTransferJobs }] = await Promise.all([
        import('@lobechat/database'),
        import('@/business/server/agent-transfer/jobRunner'),
      ]);
      await resumePendingAgentTransferJobs(await getServerDB());
    })().catch((err) => {
      console.error('[Instrumentation] Failed to resume agent-transfer jobs:', err);
    });
  }

  // Replay the conversations the deploy script queued right before it stopped
  // the old container. `scripts/deploy-custom-image.sh` records the runs it is
  // about to interrupt; a normal restart (no deploy) finds an empty queue and
  // does nothing. Tasks replay by default; plain chats need
  // `RESUME_CHAT_AFTER_DEPLOY=1` because re-sending their last message repeats
  // a turn. `RESUME_AFTER_DEPLOY=0` switches the feature off entirely.
  if (
    process.env.NEXT_RUNTIME === 'nodejs' &&
    process.env.DATABASE_URL &&
    !process.env.VERCEL_ENV &&
    process.env.RESUME_AFTER_DEPLOY !== '0'
  ) {
    void (async () => {
      const [{ getServerDB }, { resumePendingDeployResumes }] = await Promise.all([
        import('@lobechat/database'),
        import('@/server/services/deployResume'),
      ]);
      await resumePendingDeployResumes(await getServerDB());
    })().catch((err) => {
      console.error('[Instrumentation] Failed to resume deploy-interrupted conversations:', err);
    });
  }

  // MCP recovery starts with the Agent runtime (see `ensureMcpRecoveryWorker`), not here: importing
  // it from this entry copies the whole runtime graph into every server route's build.


  // Note: messenger system bot connections (Discord/Telegram) are managed
  // entirely from dc-center's System Bots admin — save / enable / forceReconnect
  // mutations call MessageGateway directly. The main app's only role here is
  // to receive forwarded events at `/api/agent/messenger/webhooks/<platform>`,
  // which doesn't require any startup work.

  if (process.env.NODE_ENV !== 'production' && !process.env.ENABLE_TELEMETRY_IN_DEV) {
    return;
  }

  const shouldEnable = process.env.ENABLE_TELEMETRY && process.env.NEXT_RUNTIME === 'nodejs';
  if (!shouldEnable) {
    return;
  }

  await import('./instrumentation.node');
}
