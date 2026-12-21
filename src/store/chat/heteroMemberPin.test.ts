import { beforeEach, describe, expect, it } from 'vitest';

import {
  getHeteroMemberPin,
  stageHeteroMemberPin,
  useHeteroMemberPinStore,
} from './heteroMemberPin';

describe('stageHeteroMemberPin', () => {
  beforeEach(() => {
    useHeteroMemberPinStore.setState({ pins: {} });
  });

  it('keeps an earlier effort when only the speed changes', () => {
    stageHeteroMemberPin('agent-a', { effort: 'high' });
    stageHeteroMemberPin('agent-a', { speed: 'fast' });

    expect(getHeteroMemberPin('agent-a')).toEqual({ effort: 'high', speed: 'fast' });
  });

  it('keeps each agent apart', () => {
    stageHeteroMemberPin('agent-a', { effort: 'high' });
    stageHeteroMemberPin('agent-b', { speed: 'fast' });

    expect(getHeteroMemberPin('agent-a')).toEqual({ effort: 'high' });
    expect(getHeteroMemberPin('agent-b')).toEqual({ speed: 'fast' });
  });
});
