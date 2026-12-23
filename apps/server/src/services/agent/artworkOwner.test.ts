import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AgentModel } from '@/database/models/agent';
import { bindReferencedFiles } from '@/server/services/file/bindReferencedFiles';

import { AgentService } from './index';

vi.mock('@/database/models/agent', () => ({ AgentModel: vi.fn() }));
vi.mock('@/database/models/user', () => ({ UserModel: vi.fn() }));
vi.mock('@/database/models/resourcePermission', () => ({ ResourcePermissionModel: vi.fn() }));
vi.mock('@/server/services/file/bindReferencedFiles', () => ({ bindReferencedFiles: vi.fn() }));

const COVER = 'https://bucket.example.com/assets/1/cover.png?X-Amz-Signature=sig';
const AVATAR = 'https://bucket.example.com/assets/1/avatar.png?X-Amz-Signature=sig';

const boundUrls = () => vi.mocked(bindReferencedFiles).mock.calls.flatMap(([, args]) => args.urls);

describe('AgentService binds the artwork an agent shows', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(AgentModel).mockImplementation(function () {
      return {
        create: vi.fn(async () => ({ id: 'agt_1', visibility: 'private' })),
        getAgentConfigById: vi.fn(async () => ({ id: 'agt_1' })),
        getSlugAndModelById: vi.fn(async () => ({ slug: null })),
        updateConfig: vi.fn(),
      } as any;
    });
  });

  it('binds a cover set on an existing agent', async () => {
    const service = new AgentService({} as any, 'user-1');
    vi.spyOn(service, 'getAgentConfigById').mockResolvedValue({ id: 'agt_1' } as any);

    await service.updateAgentConfig('agt_1', { backgroundColor: COVER });

    expect(boundUrls()).toEqual([COVER]);
    expect(vi.mocked(bindReferencedFiles).mock.calls[0][1].owner).toEqual({
      id: 'agt_1',
      kind: 'agent',
      type: 'avatar',
    });
  });

  it('binds both the avatar and the cover a new agent is created with', async () => {
    await new AgentService({} as any, 'user-1').createAgent({
      config: { avatar: AVATAR, backgroundColor: COVER } as any,
    });

    expect(boundUrls()).toEqual([AVATAR, COVER]);
  });

  it('binds nothing for a legacy color background', async () => {
    const service = new AgentService({} as any, 'user-1');
    vi.spyOn(service, 'getAgentConfigById').mockResolvedValue({ id: 'agt_1' } as any);

    await service.updateAgentConfig('agt_1', { backgroundColor: '#ff0000' });

    expect(bindReferencedFiles).not.toHaveBeenCalled();
  });
});
