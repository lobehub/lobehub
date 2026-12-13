import { OtelQstashClient } from '@/libs/qstash';
import { parseMemoryExtractionConfig } from '@/server/globalConfig/parseMemoryExtractionConfig';

const { upstashWorkflowExtraHeaders } = parseMemoryExtractionConfig();

// NOTICE(@nekomeowww): Scenarios like Vercel Deployment Protection require custom headers on
// intermediate `context.run(...)` calls (which don't accept per-call headers). We inject them via
// a shared QStash client. See:
// https://upstash.com/docs/workflow/troubleshooting/vercel#step-2-pass-header-when-triggering
export const createWorkflowQstashClient = () =>
  new OtelQstashClient({
    headers: { ...upstashWorkflowExtraHeaders },
    token: process.env.QSTASH_TOKEN!,
    // NOTICE: `baseUrl` is the key the SDK reads. Without it, step-continuation messages are
    // published to the default `qstash.upstash.io` while the run may have been created through
    // `QSTASH_URL` (regional endpoint or a local dev server) — the run then stays at RUN_STARTED
    // with only the `init` step done and no callback ever reaches the app. See #16636 / #15497.
    ...(process.env.QSTASH_URL ? { baseUrl: process.env.QSTASH_URL } : {}),
  });

export { upstashWorkflowExtraHeaders };
