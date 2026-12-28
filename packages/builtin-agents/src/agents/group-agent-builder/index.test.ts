import {
  GroupAgentBuilderIdentifier,
  GroupAgentBuilderManifest,
} from '@lobechat/builtin-tool-group-agent-builder';
import { describe, expect, it } from 'vitest';

import { getAgentRuntimeConfig } from '../../index';
import { BUILTIN_AGENT_SLUGS } from '../../types';

describe('GROUP_AGENT_BUILDER runtime', () => {
  it('leaves the tool prompt to the enabled tool, so it is sent once', () => {
    const runtime = getAgentRuntimeConfig(BUILTIN_AGENT_SLUGS.groupAgentBuilder, {});

    expect(runtime?.plugins).toContain(GroupAgentBuilderIdentifier);
    expect(GroupAgentBuilderManifest.systemRole).toBeTruthy();
    expect(runtime?.systemRole).toBeTruthy();
    expect(runtime?.systemRole).not.toContain(GroupAgentBuilderManifest.systemRole);
  });
});
