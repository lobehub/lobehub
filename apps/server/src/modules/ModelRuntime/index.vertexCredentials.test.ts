// @vitest-environment node
import { LobeVertexAI } from '@lobechat/model-runtime/vertexai';
import { ModelProvider } from 'model-bank';
import { afterEach, expect, it, vi } from 'vitest';

import { initModelRuntimeWithUserPayload } from './index';

afterEach(() => vi.restoreAllMocks());

it.each(['external_account', 'authorized_user', 'service_account'])(
  'rejects unsupported or incomplete %s credentials before SDK initialization',
  (type) => {
    const init = vi.spyOn(LobeVertexAI, 'initFromVertexAI');
    expect(() =>
      initModelRuntimeWithUserPayload(ModelProvider.VertexAI, { apiKey: JSON.stringify({ type }) }),
    ).toThrow();
    expect(init).not.toHaveBeenCalled();
  },
);

it('passes only service-account identity fields from user credentials', () => {
  const stop = new Error('captured SDK arguments');
  const init = vi.spyOn(LobeVertexAI, 'initFromVertexAI').mockImplementation(() => {
    throw stop;
  });
  const credential = {
    client_email: 'fixture@example.test',
    private_key: 'fixture',
    project_id: 'fixture',
    type: 'service_account',
  };
  expect(() =>
    initModelRuntimeWithUserPayload(ModelProvider.VertexAI, {
      apiKey: JSON.stringify({
        ...credential,
        token_uri: 'https://ignored.invalid',
        universe_domain: 'ignored.invalid',
      }),
    }),
  ).toThrow(stop);
  expect(init.mock.calls[0]?.[0]?.googleAuthOptions?.credentials).toEqual(credential);
});
