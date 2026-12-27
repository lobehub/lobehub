import { describe, expect, it } from 'vitest';

import { CredsManifest } from './manifest';
import { resolveCredsRestrictedManifest } from './resolveRestrictedManifest';
import { buildCredsSystemPrompt, systemPrompt } from './systemRole';
import { CredsApiName } from './types';

const allApiNames = CredsManifest.api.map((api) => api.name);
const withoutForm = allApiNames.filter((name) => name !== CredsApiName.requestCredsInput);

describe('resolveCredsRestrictedManifest', () => {
  it('sends a Channel run to the credential card when the Channel offers it', () => {
    const manifest = resolveCredsRestrictedManifest({
      allowedApiNames: withoutForm,
      channelApis: ['readMessages', 'requestCredential'],
      restriction: 'unattended',
    });

    expect(manifest?.api.map((api) => api.name)).toEqual(withoutForm);
    expect(manifest?.systemRole).toBe(buildCredsSystemPrompt('channelCard'));
    expect(manifest?.systemRole).toContain('`requestCredential`');
    expect(manifest?.systemRole).not.toContain('requestCredsInput');
    // The saved credentials stay listed: the run uses them instead of guessing keys.
    expect(manifest?.systemRole).toContain('{{CREDS_LIST}}');
  });

  it('only says what is missing when no card can be posted', () => {
    for (const channelApis of [[], ['readMessages']]) {
      const manifest = resolveCredsRestrictedManifest({
        allowedApiNames: withoutForm,
        channelApis,
        restriction: 'unattended',
      });
      expect(manifest?.systemRole).toBe(buildCredsSystemPrompt('none'));
      expect(manifest?.systemRole).not.toContain('requestCredsInput');
      expect(manifest?.systemRole).not.toContain('requestCredential');
      expect(manifest?.systemRole).toContain('{{CREDS_LIST}}');
    }
  });

  it('leaves other subsets and restrictions to the caller', () => {
    expect(
      resolveCredsRestrictedManifest({ allowedApiNames: withoutForm, restriction: 'agentShare' }),
    ).toBeUndefined();
    expect(
      resolveCredsRestrictedManifest({
        allowedApiNames: withoutForm.slice(1),
        restriction: 'unattended',
      }),
    ).toBeUndefined();
    expect(
      resolveCredsRestrictedManifest({ allowedApiNames: allApiNames, restriction: 'unattended' }),
    ).toBeUndefined();
  });
});

describe('buildCredsSystemPrompt', () => {
  it('keeps the secure form as the default', () => {
    expect(systemPrompt).toBe(buildCredsSystemPrompt('form'));
    expect(CredsManifest.systemRole).toBe(systemPrompt);
    expect(systemPrompt).toContain('requestCredsInput({ key: "openai"');
    expect(systemPrompt).toContain('<credential_collection_triggers>');
  });
});
