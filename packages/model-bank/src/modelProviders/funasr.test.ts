import { describe, expect, it } from 'vitest';

import FunASRProvider from './funasr';
import { getDefaultModelProviderList } from './index';

describe('FunASR provider card', () => {
  it('registers a keyless OpenAI-compatible local endpoint', () => {
    expect(FunASRProvider).toMatchObject({
      chatModels: [],
      id: 'funasr',
      name: 'FunASR',
      settings: {
        disableBrowserRequest: true,
        proxyUrl: { placeholder: 'http://127.0.0.1:8000/v1' },
        sdkType: 'openai',
        showApiKey: false,
        showChecker: false,
        showModelFetcher: false,
      },
      url: 'https://www.funasr.com',
    });
  });

  it('is discoverable in the builtin provider list', () => {
    expect(getDefaultModelProviderList().filter(({ id }) => id === 'funasr')).toEqual([
      FunASRProvider,
    ]);
  });
});
