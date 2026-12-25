import { withOtelMetricsForUpstashWorkflows } from '@lobechat/observability-otel/modules/upstash-workflow';
import { serve } from '@upstash/workflow/hono';
import { Hono } from 'hono';

import { createWorkflowQstashClient } from '../qstashClient';
import { autoDispatchHandler, autoDispatchWorkflowOptions } from './workflows/autoDispatch';
import {
  autoProcessUserHandler,
  autoProcessUserWorkflowOptions,
} from './workflows/autoProcessUser';
import {
  autoUpdatePersonaHandler,
  autoUpdatePersonaWorkflowOptions,
} from './workflows/autoUpdatePersona';
import { consolidationHandler, consolidationWorkflowOptions } from './workflows/consolidation';
import { hourlyWorkflowHandler, hourlyWorkflowOptions } from './workflows/hourly';
import { personaUpdateHandler, personaUpdateWorkflowOptions } from './workflows/personaUpdate';
import { processTopicHandler, processTopicWorkflowOptions } from './workflows/processTopic';
import { processTopicsHandler, processTopicsWorkflowOptions } from './workflows/processTopics';
import { processUsersHandler, processUsersWorkflowOptions } from './workflows/processUsers';
import {
  processUserTopicsHandler,
  processUserTopicsWorkflowOptions,
} from './workflows/processUserTopics';

const app = new Hono();

app.post(
  '/auto/dispatch',
  serve(
    withOtelMetricsForUpstashWorkflows(autoDispatchHandler, {
      url: '/api/workflows/memory-user-memory/auto/dispatch',
    }),
    { ...autoDispatchWorkflowOptions, qstashClient: createWorkflowQstashClient() },
  ),
);

app.post(
  '/auto/process-user',
  serve(
    withOtelMetricsForUpstashWorkflows(autoProcessUserHandler, {
      url: '/api/workflows/memory-user-memory/auto/process-user',
    }),
    { ...autoProcessUserWorkflowOptions, qstashClient: createWorkflowQstashClient() },
  ),
);

app.post(
  '/auto/update-persona',
  serve(
    withOtelMetricsForUpstashWorkflows(autoUpdatePersonaHandler, {
      url: '/api/workflows/memory-user-memory/auto/update-persona',
    }),
    { ...autoUpdatePersonaWorkflowOptions, qstashClient: createWorkflowQstashClient() },
  ),
);

app.post(
  '/call-cron-hourly-analysis',
  serve(
    withOtelMetricsForUpstashWorkflows(hourlyWorkflowHandler, {
      url: '/api/workflows/memory-user-memory/call-cron-hourly-analysis',
    }),
    {
      ...hourlyWorkflowOptions,
      qstashClient: createWorkflowQstashClient(),
    },
  ),
);

app.post(
  '/pipelines/consolidation/run',
  serve(
    withOtelMetricsForUpstashWorkflows(consolidationHandler, {
      url: '/api/workflows/memory-user-memory/pipelines/consolidation/run',
    }),
    { ...consolidationWorkflowOptions, qstashClient: createWorkflowQstashClient() },
  ),
);

app.post(
  '/pipelines/persona/update-writing',
  serve(
    withOtelMetricsForUpstashWorkflows(personaUpdateHandler, {
      url: '/api/workflows/memory-user-memory/pipelines/persona/update-writing',
    }),
    { ...personaUpdateWorkflowOptions, qstashClient: createWorkflowQstashClient() },
  ),
);

app.post(
  '/pipelines/chat-topic/process-users',
  serve(
    withOtelMetricsForUpstashWorkflows(processUsersHandler, {
      url: '/api/workflows/memory-user-memory/pipelines/chat-topic/process-users',
    }),
    {
      ...processUsersWorkflowOptions,
      qstashClient: createWorkflowQstashClient(),
    },
  ),
);

app.post(
  '/pipelines/chat-topic/process-user-topics',
  serve(
    withOtelMetricsForUpstashWorkflows(processUserTopicsHandler, {
      url: '/api/workflows/memory-user-memory/pipelines/chat-topic/process-user-topics',
    }),
    {
      ...processUserTopicsWorkflowOptions,
      qstashClient: createWorkflowQstashClient(),
    },
  ),
);

app.post(
  '/pipelines/chat-topic/process-topics',
  serve(
    withOtelMetricsForUpstashWorkflows(processTopicsHandler, {
      url: '/api/workflows/memory-user-memory/pipelines/chat-topic/process-topics',
    }),
    { ...processTopicsWorkflowOptions, qstashClient: createWorkflowQstashClient() },
  ),
);

app.post(
  '/pipelines/chat-topic/process-topic',
  serve(
    withOtelMetricsForUpstashWorkflows(processTopicHandler, {
      url: '/api/workflows/memory-user-memory/pipelines/chat-topic/process-topic',
    }),
    { ...processTopicWorkflowOptions, qstashClient: createWorkflowQstashClient() },
  ),
);

export default app;
