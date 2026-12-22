import { SlidesIdentifier } from '@lobechat/builtin-tool-slides';
import { describe, expect, it, vi } from 'vitest';

import { resolveRunSettings } from '../runSettings';

const resolveWith = (userPreference: () => Promise<unknown>) =>
  resolveRunSettings({
    agentConfig: { chatConfig: {} },
    runFacts: { userPreference, userSettings: async () => undefined },
  } as unknown as Parameters<typeof resolveRunSettings>[0]);

describe('resolveRunSettings: slides tool', () => {
  it('is offered only to users with the slides editor lab on', async () => {
    const on = await resolveWith(async () => ({ lab: { enableSlidesEditor: true } }));
    const off = await resolveWith(async () => ({ lab: {} }));

    expect(on.uninstalledBuiltinIds).not.toContain(SlidesIdentifier);
    expect(off.uninstalledBuiltinIds).toContain(SlidesIdentifier);
  });

  it('stays hidden when the preference cannot be read', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const settings = await resolveWith(async () => {
      throw new Error('db down');
    });

    expect(settings.uninstalledBuiltinIds).toContain(SlidesIdentifier);
  });
});
