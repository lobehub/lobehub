import { describe, expect, it } from 'vitest';

import { LocalSystemManifest } from '../manifest';
import { systemPrompt } from '../systemRole';
import { RETIRED_LOCAL_SYSTEM_APIS } from '../types';

describe('what the local system offers a model', () => {
  const offered = LocalSystemManifest.api.map((api) => api.name);

  it('offers one way to do each thing', () => {
    expect(offered).toEqual([
      'readFile',
      'searchFiles',
      'writeFile',
      'editFile',
      'runCommand',
      'getCommandOutput',
      'killCommand',
      'grepContent',
    ]);
  });

  it('does not mention a call that is not offered', () => {
    const text = systemPrompt + JSON.stringify(LocalSystemManifest.api);
    for (const name of RETIRED_LOCAL_SYSTEM_APIS) expect(text).not.toContain(name);
  });

  it('keeps the facts of a device behind the text that every run shares', () => {
    const shared = systemPrompt.slice(0, systemPrompt.indexOf('<user_context>'));
    expect(shared).not.toMatch(/\{\{(?:workingDirectory|platform|arch|\w+Path)\}\}/);
  });
});
