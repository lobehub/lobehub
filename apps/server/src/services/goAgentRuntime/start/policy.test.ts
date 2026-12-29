// @vitest-environment node
import type { AgentState } from '@lobechat/agent-runtime';
import { CredsApiName, CredsManifest } from '@lobechat/builtin-tool-creds';
import { ChannelApiName, ChannelIdentifier } from '@lobechat/const';
import { describe, expect, it } from 'vitest';

import { restrictedInstructions } from './policy';

const state = (manifestMap: Record<string, unknown>) =>
  ({ operationToolSet: { manifestMap } }) as unknown as AgentState;
const channel = { api: [{ name: ChannelApiName.requestCredential }] };

describe('restrictedInstructions', () => {
  it('has the instructions of every tool that loses what waits for a person', () => {
    const { [CredsManifest.identifier]: creds } = restrictedInstructions(
      state({ [ChannelIdentifier]: channel, [CredsManifest.identifier]: CredsManifest }),
    )!;
    expect(creds.apis).not.toContain(CredsApiName.requestCredsInput);
    expect(creds.apis).toHaveLength(CredsManifest.api.length - 1);
    expect(creds.channel).toContain(ChannelApiName.requestCredential);
    expect(creds.alone).not.toContain(ChannelApiName.requestCredential);
    expect(creds.alone).not.toContain(CredsApiName.requestCredsInput);
  });

  it('has none for a run without such tools', () => {
    expect(restrictedInstructions(state({ [ChannelIdentifier]: channel }))).toBeUndefined();
  });
});
