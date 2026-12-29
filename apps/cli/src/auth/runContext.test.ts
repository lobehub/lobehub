import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { createPrewarmRunContext } from '@lobechat/heterogeneous-agents/spawn';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { hydrateJwtFromFile } from './envJwt';
import { hydrateRunContextFromFile } from './runContext';

describe('hydrateRunContextFromFile', () => {
  let dir: string;
  let contextPath: string;

  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'lh-runctx-'));
    contextPath = path.join(dir, 'context.json');
  });

  afterEach(async () => {
    await rm(dir, { force: true, recursive: true });
  });

  it('fills the run identity the file carries', async () => {
    await writeFile(
      contextPath,
      JSON.stringify({
        LOBEHUB_AGENT_ID: 'agt_1',
        LOBEHUB_OPERATION_ID: 'op_1',
        LOBEHUB_TOPIC_ID: 'tpc_1',
      }),
    );
    const env: NodeJS.ProcessEnv = { LOBEHUB_RUN_CONTEXT_FILE: contextPath };
    hydrateRunContextFromFile(env);
    expect(env).toMatchObject({
      LOBEHUB_AGENT_ID: 'agt_1',
      LOBEHUB_OPERATION_ID: 'op_1',
      LOBEHUB_TOPIC_ID: 'tpc_1',
    });
  });

  it('keeps keys the env already defines, even empty ones', async () => {
    await writeFile(
      contextPath,
      JSON.stringify({ LOBEHUB_AGENT_ID: 'agt_1', LOBEHUB_TOPIC_ID: 't' }),
    );
    const env: NodeJS.ProcessEnv = {
      LOBEHUB_AGENT_ID: '',
      LOBEHUB_RUN_CONTEXT_FILE: contextPath,
      LOBEHUB_TOPIC_ID: 'mine',
    };
    hydrateRunContextFromFile(env);
    expect(env.LOBEHUB_AGENT_ID).toBe('');
    expect(env.LOBEHUB_TOPIC_ID).toBe('mine');
  });

  it('never sets a key outside the run identity, the JWT included', async () => {
    await writeFile(contextPath, JSON.stringify({ LOBEHUB_JWT: 'x', PATH: '/evil' }));
    const env: NodeJS.ProcessEnv = { LOBEHUB_RUN_CONTEXT_FILE: contextPath };
    hydrateRunContextFromFile(env);
    expect(env.LOBEHUB_JWT).toBeUndefined();
    expect(env.PATH).toBeUndefined();
  });

  it('sets nothing for a missing, empty or malformed file', async () => {
    for (const content of [undefined, '', '{not json', '"text"']) {
      if (content !== undefined) await writeFile(contextPath, content);
      const env: NodeJS.ProcessEnv = {
        LOBEHUB_RUN_CONTEXT_FILE: content === undefined ? `${contextPath}x` : contextPath,
      };
      hydrateRunContextFromFile(env);
      expect(env.LOBEHUB_OPERATION_ID).toBeUndefined();
    }
  });

  it('reads what a prewarmed wrapper writes at claim, and nothing before it', async () => {
    const context = await createPrewarmRunContext();
    try {
      const before: NodeJS.ProcessEnv = { ...context.env };
      hydrateJwtFromFile(before);
      hydrateRunContextFromFile(before);
      expect(before.LOBEHUB_JWT).toBeUndefined();
      expect(before.LOBEHUB_AGENT_ID).toBeUndefined();

      await context.bind({
        agentId: 'agt_1',
        jwt: 'header.payload.sig',
        operationId: 'op_1',
        serverUrl: 'https://example.com',
        topicId: 'tpc_1',
      });
      const after: NodeJS.ProcessEnv = { ...context.env };
      hydrateJwtFromFile(after);
      hydrateRunContextFromFile(after);
      expect(after).toMatchObject({
        LOBEHUB_AGENT_ID: 'agt_1',
        LOBEHUB_JWT: 'header.payload.sig',
        LOBEHUB_OPERATION_ID: 'op_1',
        LOBEHUB_SERVER: 'https://example.com',
        LOBEHUB_TOPIC_ID: 'tpc_1',
      });
    } finally {
      await context.cleanup();
    }
  });
});
