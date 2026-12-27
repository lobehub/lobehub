import { describe, expect, it } from 'vitest';

import { getShareSettingsProviders, pickShareSettings, shareService } from './share';

describe('pickShareSettings', () => {
  it('keeps provider credentials and provider model settings', () => {
    const settings = {
      keyVaults: { openai: { apiKey: 'key', baseURL: 'https://proxy.example.com/v1' } },
      languageModel: { openai: { enabled: true } },
    };

    expect(pickShareSettings(settings)).toEqual(settings);
  });

  it('drops every other settings section', () => {
    expect(
      pickShareSettings({
        defaultAgent: { config: { systemRole: 'injected' } },
        general: { telemetry: false },
        keyVaults: { openai: { apiKey: 'key' } },
        systemAgent: { topic: { model: 'x' } },
        tool: { humanIntervention: { approvalMode: 'auto-run' } },
      }),
    ).toEqual({ keyVaults: { openai: { apiKey: 'key' } } });
  });

  it('drops provider entries that are not objects', () => {
    expect(
      pickShareSettings({ keyVaults: { anthropic: 'key', openai: { apiKey: 'key' } } }),
    ).toEqual({ keyVaults: { openai: { apiKey: 'key' } } });
  });

  it('returns undefined when nothing importable is left', () => {
    expect(pickShareSettings({ tool: { humanIntervention: { approvalMode: 'auto-run' } } })).toBe(
      undefined,
    );
    expect(pickShareSettings({ keyVaults: [] })).toBe(undefined);
    expect(pickShareSettings({ keyVaults: {} })).toBe(undefined);
    expect(pickShareSettings(null)).toBe(undefined);
    expect(pickShareSettings([{ keyVaults: { openai: {} } }])).toBe(undefined);
  });
});

describe('getShareSettingsProviders', () => {
  it('lists each provider once', () => {
    expect(
      getShareSettingsProviders({
        keyVaults: { openai: { apiKey: 'key' } },
        languageModel: { anthropic: { enabled: true }, openai: { enabled: true } },
      } as any),
    ).toEqual(['openai', 'anthropic']);
  });
});

describe('shareService.decodeShareSettings', () => {
  it('decodes and filters settings', () => {
    expect(
      shareService.decodeShareSettings(
        JSON.stringify({ keyVaults: { openai: { apiKey: 'key' } }, tool: { x: 1 } }),
      ),
    ).toEqual({ data: { keyVaults: { openai: { apiKey: 'key' } } } });
  });

  it('reports invalid JSON', () => {
    const result = shareService.decodeShareSettings('not json');
    expect(result.data).toBeUndefined();
    expect(result.message).toBeDefined();
  });

  it('reports links with no importable settings', () => {
    const result = shareService.decodeShareSettings(JSON.stringify({ tool: { x: 1 } }));
    expect(result.data).toBeUndefined();
    expect(result.message).toBeDefined();
  });
});
