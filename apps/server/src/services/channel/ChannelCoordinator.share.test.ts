// @vitest-environment node
import {
  SHARE_VISITOR_MAX_FILE_SIZE,
  SHARE_VISITOR_MAX_FILES_PER_TURN,
  SHARE_VISITOR_PROMPT_MAX_LENGTH,
} from '@lobechat/const';
import { TRPCError } from '@trpc/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ChannelCoordinator } from './ChannelCoordinator';
import { openChannelReply } from './replyOpening';
import type * as ShareAttachments from './shareAttachments';

const {
  admitsVisitor,
  checkSpend,
  countMessagesBySender,
  execAgent,
  executions,
  findOperation,
  findShare,
  getScopedOnlineDevices,
  importShareAttachments,
  readVisitorFiles,
  recordShareRunResult,
  resolveChannelAttachments,
  serviceOptions,
} = vi.hoisted(() => ({
  checkSpend: vi.fn(),
  countMessagesBySender: vi.fn(),
  getScopedOnlineDevices: vi.fn(),
  execAgent: vi.fn(),
  executions: {
    accepted: vi.fn(),
    candidates: vi.fn(),
    claim: vi.fn(),
    fail: vi.fn(),
    finishDispatch: vi.fn(),
    heartbeat: vi.fn(),
    input: vi.fn(),
    coAddressed: vi.fn(),
    openingReply: vi.fn(),
    primaryReply: vi.fn(),
    recentContext: vi.fn(),
    retireReservation: vi.fn(),
  },
  // The grant lookup itself is the model's test; here a live share admits the requester.
  admitsVisitor: vi.fn(async (_db: unknown, share: { visibility: string }) =>
    ['card', 'link'].includes(share.visibility),
  ),
  findOperation: vi.fn(),
  findShare: vi.fn(),
  importShareAttachments: vi.fn(),
  readVisitorFiles: vi.fn(),
  recordShareRunResult: vi.fn(),
  resolveChannelAttachments: vi.fn(),
  serviceOptions: [] as Array<{ options: unknown; userId: string }>,
}));
vi.mock('@/database/repositories/channel', () => ({
  ChannelExecutionRepository: class {
    constructor() {
      return executions;
    }
  },
}));
vi.mock('@/database/models/agentShare', () => ({
  AgentShareModel: { admitsVisitor, findByShareId: findShare },
}));
vi.mock('@/database/models/agentOperation', () => ({
  AgentOperationModel: class {
    findById = findOperation;
  },
}));
vi.mock('@/database/models/topic', () => ({
  TopicModel: class {
    countMessagesBySender = countMessagesBySender;
  },
}));
vi.mock('@/business/server/agent-share/spendGate', () => ({
  checkAgentShareSpendAllowance: checkSpend,
}));
vi.mock('@/server/services/aiAgent', () => ({
  AiAgentService: class {
    execAgent = execAgent;
    constructor(_db: unknown, userId: string, options: unknown) {
      serviceOptions.push({ options, userId });
    }
  },
}));
vi.mock('@/server/services/aiAgent/shareGate/runMetrics', () => ({ recordShareRunResult }));
vi.mock('@/server/globalConfig', () => ({
  getDeploymentDefaultAgentConfig: vi.fn(async () => ({})),
  getServerDefaultAgentConfig: () => ({}),
}));
vi.mock('@/server/services/deviceGateway', () => ({ deviceGateway: {} }));
vi.mock('@/server/services/deviceGateway/scopedDevices', () => ({ getScopedOnlineDevices }));
vi.mock('@/server/services/queue/impls', () => ({ isQueueAgentRuntimeEnabled: () => false }));
vi.mock('./attachments', () => ({ resolveChannelAttachments }));
type ShareAttachmentsModule = typeof ShareAttachments;
vi.mock('./shareAttachments', async (importOriginal) => ({
  ...(await importOriginal<ShareAttachmentsModule>()),
  importShareAttachments,
  readVisitorFiles,
}));
vi.mock('./ChannelRoutingService', () => ({
  ChannelRoutingService: class {
    advance = vi.fn().mockResolvedValue(undefined);
  },
}));
vi.mock('./notify', () => ({ notifyChannel: vi.fn() }));
vi.mock('./queue', () => ({ registerLocalChannelAdvance: vi.fn(), wakeChannel: vi.fn() }));
vi.mock('./replyOpening', () => ({ openChannelReply: vi.fn() }));
vi.mock('./worktree', () => ({ createChannelWorktree: vi.fn() }));

const share = { ownerId: 'owner', shareId: 'share-1', workspaceId: 'owner-ws' };
const liveShare = {
  agentId: 'agt_shared',
  ownerId: 'owner',
  shareConfig: { maxMessagesPerVisitor: 2, monthlySpendLimit: 5, toolGrants: [] },
  shareId: 'share-1',
  visibility: 'link',
  workspaceId: 'owner-ws',
};

const coordinator = () => {
  executions.candidates.mockResolvedValue({
    heads: [{ id: 'job', memberId: 'member', status: 'queued' }],
    inFlight: [],
  });
  const query = (rows: unknown[]) => {
    const result = Object.assign(Promise.resolve(rows), {
      from: vi.fn(),
      innerJoin: vi.fn(),
      leftJoin: vi.fn(),
      limit: vi.fn(),
      orderBy: vi.fn(),
      where: vi.fn(),
    });
    for (const method of ['from', 'innerJoin', 'leftJoin', 'where', 'orderBy', 'limit'] as const)
      result[method].mockReturnValue(result);
    return result;
  };
  const select = vi
    .fn()
    .mockReturnValue(query([]))
    .mockReturnValueOnce(
      query([{ id: 'channel', projectId: 'visitor-project', workspaceId: null }]),
    )
    .mockReturnValueOnce(query([]));
  return new ChannelCoordinator({ select } as never);
};

describe('dispatching a contact’s shared Agent', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    serviceOptions.length = 0;
    getScopedOnlineDevices.mockResolvedValue([]);
    executions.input.mockResolvedValue([]);
    executions.recentContext.mockResolvedValue({ messages: [], omitted: 0 });
    executions.primaryReply.mockResolvedValue(null);
    executions.coAddressed.mockResolvedValue([]);
    executions.openingReply.mockResolvedValue(undefined);
    executions.heartbeat.mockResolvedValue(true);
    execAgent.mockResolvedValue({ success: true });
    findShare.mockResolvedValue(liveShare);
    readVisitorFiles.mockResolvedValue([]);
    importShareAttachments.mockResolvedValue([]);
    checkSpend.mockResolvedValue({ allowed: true });
    countMessagesBySender.mockResolvedValue(1);
    findOperation.mockResolvedValue({ status: 'idle' });
    executions.claim.mockResolvedValue({
      job: {
        channelId: 'channel',
        executionConfig: { runtime: 'native', share },
        id: 'job',
        leaseOwner: 'dispatcher',
        manifest: {
          cutoffSequence: 1,
          requestMessageId: 'message',
          requesterMemberId: 'visitor-member',
          self: { agentId: 'agt_shared', memberId: 'member', name: 'Shared' },
          threadId: null,
          threadRootSequence: null,
        },
        operationId: 'op',
      },
      member: { agentId: 'agt_shared' },
      topic: { id: 'topic', senderId: 'visitor', userId: 'owner' },
    });
  });

  it('runs as the owner, in the owner’s scope, under the live share gate', async () => {
    await coordinator().advance('channel');

    expect(serviceOptions).toEqual([
      { options: { includeShareVisitor: true, workspaceId: 'owner-ws' }, userId: 'owner' },
    ]);
    const [params] = execAgent.mock.calls[0];
    expect(params.shareGate).toEqual({
      agentId: 'agt_shared',
      // The live share sets no `deviceAccess`, so the Channel visitor gets no device.
      canUseDevice: false,
      shareConfig: liveShare.shareConfig,
      shareId: 'share-1',
      visitorUserId: 'visitor',
    });
    // Neither the visitor's project nor the visitor's files reach the owner's run.
    expect(params.appContext).toEqual({ topicId: 'topic' });
    expect(resolveChannelAttachments).not.toHaveBeenCalled();
    expect(checkSpend).toHaveBeenCalledWith(
      expect.objectContaining({
        monthlySpendLimit: 5,
        ownerUserId: 'owner',
        visitorUserId: 'visitor',
      }),
    );
    expect(executions.accepted).toHaveBeenCalledWith('channel', 'job');
  });

  it('records the run as a share run that runs only granted tools without approval', async () => {
    await coordinator().advance('channel');

    const [params] = execAgent.mock.calls[0];
    expect(params.trigger).toBe('agent_share');
    // Nobody can approve mid-run; the share gate limits the run to the granted tools.
    expect(params.userInterventionConfig).toEqual({ approvalMode: 'headless' });
    expect(params.shareGate).toBeDefined();
  });

  it('runs a card-only share for a requester its owner granted it to', async () => {
    findShare.mockResolvedValue({ ...liveShare, visibility: 'card' });
    await coordinator().advance('channel');

    expect(admitsVisitor).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ visibility: 'card' }),
      expect.any(String),
    );
    expect(execAgent).toHaveBeenCalled();
  });

  it.each([
    [
      'the share was paused',
      () => findShare.mockResolvedValue({ ...liveShare, visibility: 'private' }),
    ],
    [
      'a card-only share no longer admits the requester',
      () => {
        findShare.mockResolvedValue({ ...liveShare, visibility: 'card' });
        admitsVisitor.mockResolvedValueOnce(false);
      },
    ],
    [
      'the share moved to another owner',
      () => findShare.mockResolvedValue({ ...liveShare, ownerId: 'x' }),
    ],
    ['the monthly limit is reached', () => checkSpend.mockResolvedValue({ allowed: false })],
  ])('submits nothing when %s', async (_, arrange) => {
    arrange();
    await coordinator().advance('channel');

    expect(execAgent).not.toHaveBeenCalled();
    expect(executions.retireReservation).toHaveBeenCalledWith(
      'channel',
      'job',
      expect.toBeOneOf([undefined, expect.any(Object)]),
    );
  });

  // The visitor saw only "no reason recorded" when the owner's monthly cap refused the reply.
  it('records the spend-limit refusal so the visitor learns why', async () => {
    checkSpend.mockResolvedValue({ allowed: false });
    await coordinator().advance('channel');

    expect(executions.retireReservation).toHaveBeenCalledWith('channel', 'job', {
      message: 'This shared Agent reached its monthly usage limit',
      type: 'ShareSpendLimitExceeded',
    });
  });

  // A share whose visitor funds ran out is lifted by a tip, so its refusal must say so.
  it("records the refusal the spend gate names, given the share's tipping setting", async () => {
    findShare.mockResolvedValue({
      ...liveShare,
      shareConfig: { ...liveShare.shareConfig, tipsEnabled: true },
    });
    checkSpend.mockResolvedValue({ allowed: false, errorType: 'ShareFundingExhausted' });
    await coordinator().advance('channel');

    expect(checkSpend).toHaveBeenCalledWith(expect.objectContaining({ tipsEnabled: true }));
    expect(executions.retireReservation).toHaveBeenCalledWith('channel', 'job', {
      message: 'This shared Agent has run out of funds for visitor replies',
      type: 'ShareFundingExhausted',
    });
  });

  // A refusal before the run starts never reaches the runtime's completion, so the share's
  // failure dashboard missed every limit refusal (trigger stays `channel` on these rows).
  it('counts a refused reply as a share admission refusal by its type', async () => {
    checkSpend.mockResolvedValue({ allowed: false });
    executions.retireReservation.mockResolvedValue('error');
    await coordinator().advance('channel');

    expect(recordShareRunResult).toHaveBeenCalledExactlyOnceWith({
      errorType: 'ShareSpendLimitExceeded',
      outcome: 'refused',
      stage: 'admission',
    });
  });

  it('counts an untyped dispatch failure as an admission error', async () => {
    findShare.mockResolvedValue({ ...liveShare, ownerId: 'x' });
    executions.retireReservation.mockResolvedValue('error');
    await coordinator().advance('channel');

    expect(recordShareRunResult).toHaveBeenCalledExactlyOnceWith({
      errorType: undefined,
      outcome: 'error',
      stage: 'admission',
    });
  });

  it('counts nothing at dispatch for a run that started', async () => {
    await coordinator().advance('channel');

    expect(recordShareRunResult).not.toHaveBeenCalled();
  });

  it('counts a reply its requester cancelled before the run as interrupted, not a failure', async () => {
    checkSpend.mockResolvedValue({ allowed: false });
    executions.retireReservation.mockResolvedValue('interrupted');
    await coordinator().advance('channel');

    expect(recordShareRunResult).toHaveBeenCalledExactlyOnceWith({
      outcome: 'interrupted',
      stage: 'admission',
    });
  });

  // The visitor pressed Stop after the reply was reserved but before its run started.
  it.each([
    [{ share }, 1],
    [{ runtime: 'native' }, 0],
  ])('counts a reply stopped before its run started (%o)', async (config, calls) => {
    executions.retireReservation.mockResolvedValue('interrupted');
    const row = { config, operation: { userId: 'owner' } };
    const query = Object.assign(Promise.resolve([row]), {
      from: () => query,
      innerJoin: () => query,
      where: () => query,
    });
    await new ChannelCoordinator({ select: () => query } as never).stopWriters([
      { channelId: 'channel', id: 'job', operationId: 'op' },
    ]);

    expect(recordShareRunResult).toHaveBeenCalledTimes(calls);
    if (calls)
      expect(recordShareRunResult).toHaveBeenCalledWith({
        outcome: 'interrupted',
        stage: 'admission',
      });
  });

  it('counts nothing when another worker already settled the reservation', async () => {
    checkSpend.mockResolvedValue({ allowed: false });
    executions.retireReservation.mockResolvedValue(false);
    await coordinator().advance('channel');

    expect(recordShareRunResult).not.toHaveBeenCalled();
  });

  // A shared Claude Code / Codex Agent's run stops at the share gate when the share grants the
  // visitor no device, or the owner's device is offline; the visitor must learn which.
  it.each(['ShareHeterogeneousAgentUnsupported', 'ShareHeteroDeviceUnavailable'])(
    'records the share gate’s %s refusal so the visitor learns why',
    async (type) => {
      execAgent.mockRejectedValue(new TRPCError({ code: 'FORBIDDEN', message: type }));
      await coordinator().advance('channel');

      expect(executions.retireReservation).toHaveBeenCalledWith('channel', 'job', {
        message: expect.not.stringContaining(type),
        type,
      });
    },
  );

  // Sending no longer refuses for a share's limits: the reply fails here, so the visitor's message
  // stays and its failure explains the limit after a reload.
  it('refuses a prompt beyond the share’s length cap before submission', async () => {
    executions.input.mockResolvedValue([
      {
        author: { id: 'visitor', name: 'Visitor', type: 'user' },
        content: 'x'.repeat(SHARE_VISITOR_PROMPT_MAX_LENGTH + 1),
        id: 'message',
      },
    ]);
    await coordinator().advance('channel');

    expect(execAgent).not.toHaveBeenCalled();
    expect(executions.retireReservation).toHaveBeenCalledWith('channel', 'job', {
      message: `Messages to a shared Agent are limited to ${SHARE_VISITOR_PROMPT_MAX_LENGTH} characters`,
      type: 'SharePromptTooLong',
    });
  });

  describe('with the visitor’s attachments', () => {
    const visitor = { id: 'visitor', name: 'Visitor', type: 'user' };
    const pptx = {
      fileType: 'application/vnd.ms-powerpoint',
      id: 'file_pptx',
      name: 'slides.pptx',
      size: 1_300_000,
      url: 'files/visitor/slides.pptx',
    };

    beforeEach(() => {
      executions.input.mockResolvedValue([
        // An Agent's message in the input is not the visitor's to attach.
        {
          author: { id: 'agt_other', name: 'Other', type: 'agent' },
          content: 'x',
          fileIds: ['file_agent'],
          id: 'other',
        },
        {
          author: visitor,
          content: 'What is on the first slide?',
          fileIds: [pptx.id],
          id: 'message',
        },
      ]);
      readVisitorFiles.mockResolvedValue([pptx]);
    });

    it('copies them into the share and hands the copies to the owner’s run', async () => {
      importShareAttachments.mockResolvedValue(['file_copy']);
      await coordinator().advance('channel');

      expect(readVisitorFiles).toHaveBeenCalledWith(expect.anything(), 'visitor', [pptx.id]);
      expect(importShareAttachments).toHaveBeenCalledWith(
        expect.anything(),
        {
          agentId: 'agt_shared',
          maxFileStorage: undefined,
          ownerId: 'owner',
          shareId: 'share-1',
          visitorUserId: 'visitor',
          workspaceId: 'owner-ws',
        },
        [pptx],
      );
      expect(resolveChannelAttachments).not.toHaveBeenCalled();
      expect(execAgent.mock.calls[0][0].fileIds).toEqual(['file_copy']);
    });

    it('counts files per message, so a quoted message’s files do not refuse the reply', async () => {
      const files = Array.from({ length: SHARE_VISITOR_MAX_FILES_PER_TURN }, (_, index) => ({
        ...pptx,
        id: `file_quoted_${index}`,
      }));
      executions.input.mockResolvedValue([
        { author: visitor, content: 'Earlier', fileIds: files.map(({ id }) => id), id: 'quoted' },
        { author: visitor, content: 'And this one?', fileIds: [pptx.id], id: 'message' },
      ]);
      readVisitorFiles.mockResolvedValue([...files, pptx]);
      importShareAttachments.mockResolvedValue(['file_copy']);
      await coordinator().advance('channel');

      expect(executions.retireReservation).not.toHaveBeenCalled();
      expect(execAgent).toHaveBeenCalledOnce();
    });

    it('refuses a file beyond the share page’s size cap before copying anything', async () => {
      readVisitorFiles.mockResolvedValue([{ ...pptx, size: SHARE_VISITOR_MAX_FILE_SIZE + 1 }]);
      await coordinator().advance('channel');

      expect(importShareAttachments).not.toHaveBeenCalled();
      expect(execAgent).not.toHaveBeenCalled();
      expect(executions.retireReservation).toHaveBeenCalledWith('channel', 'job', {
        message: expect.any(String),
        type: 'ShareAttachmentTooLarge',
      });
    });

    it('refuses when the creator turned visitor attachments off', async () => {
      findShare.mockResolvedValue({
        ...liveShare,
        shareConfig: { ...liveShare.shareConfig, maxFileStorage: 0 },
      });
      await coordinator().advance('channel');

      expect(importShareAttachments).not.toHaveBeenCalled();
      expect(executions.retireReservation).toHaveBeenCalledWith('channel', 'job', {
        message: 'This shared Agent has no room for more attachments',
        type: 'ShareFileStorageExceeded',
      });
    });

    it('refuses when the copy finds the share’s storage full', async () => {
      const { ShareAttachmentRefusal } = await import('./shareAttachments');
      importShareAttachments.mockRejectedValue(
        new ShareAttachmentRefusal('ShareFileStorageExceeded'),
      );
      await coordinator().advance('channel');

      expect(execAgent).not.toHaveBeenCalled();
      expect(executions.retireReservation).toHaveBeenCalledWith('channel', 'job', {
        message: 'This shared Agent has no room for more attachments',
        type: 'ShareFileStorageExceeded',
      });
    });
  });

  // The quoted message rides in the input beside the request, but only the request is the prompt.
  it('admits a short request quoting a message beyond the length cap', async () => {
    const author = { id: 'visitor', name: 'Visitor', type: 'user' };
    executions.input.mockResolvedValue([
      { author, content: 'x'.repeat(SHARE_VISITOR_PROMPT_MAX_LENGTH + 1), id: 'quoted' },
      { author, content: 'Summarize this', id: 'message' },
    ]);
    await coordinator().advance('channel');

    expect(execAgent).toHaveBeenCalledOnce();
    expect(executions.retireReservation).not.toHaveBeenCalled();
  });

  it('refuses once the visitor sent maxMessagesPerVisitor, counted as the owner', async () => {
    countMessagesBySender.mockResolvedValue(2);
    await coordinator().advance('channel');

    expect(countMessagesBySender).toHaveBeenCalledWith({
      agentId: 'agt_shared',
      senderId: 'visitor',
    });
    expect(execAgent).not.toHaveBeenCalled();
    expect(checkSpend).not.toHaveBeenCalled();
    expect(executions.retireReservation).toHaveBeenCalledWith('channel', 'job', {
      message: 'You have sent all the messages this shared Agent allows',
      type: 'ShareMessageLimitExceeded',
    });
  });
  // A visitor past the owner's message cap is refused by the atomic turn guard inside execAgent
  // (the gate's count can race it); the receipt must still say why, as readable text.
  it('records the message-limit refusal raised by the turn guard', async () => {
    execAgent.mockRejectedValue(
      new TRPCError({ code: 'TOO_MANY_REQUESTS', message: 'ShareMessageLimitExceeded' }),
    );
    await coordinator().advance('channel');

    expect(executions.retireReservation).toHaveBeenCalledWith('channel', 'job', {
      message: 'You have sent all the messages this shared Agent allows',
      type: 'ShareMessageLimitExceeded',
    });
  });
});

// A visitor DMing someone's link-shared Claude Code Agent without its device grant used to get
// an opening ("I'll help you…") and then a "could not start" card offering a retry that could
// never succeed: the share admitted the request and only the run's own gate refused it.
describe('a shared local CLI Agent whose share does not grant the visitor its device', () => {
  const cliShare = {
    ...liveShare,
    agentAgencyConfig: { heterogeneousProvider: { type: 'claude-code' } },
    shareConfig: { ...liveShare.shareConfig, deviceAccess: 'allowlist', deviceAllowUserIds: [] },
  };

  beforeEach(() => {
    vi.resetAllMocks();
    getScopedOnlineDevices.mockResolvedValue([]);
    executions.input.mockResolvedValue([]);
    executions.recentContext.mockResolvedValue({ messages: [], omitted: 0 });
    executions.primaryReply.mockResolvedValue(null);
    executions.coAddressed.mockResolvedValue([]);
    executions.openingReply.mockResolvedValue(undefined);
    executions.heartbeat.mockResolvedValue(true);
    findShare.mockResolvedValue(cliShare);
    admitsVisitor.mockResolvedValue(true);
    checkSpend.mockResolvedValue({ allowed: true });
    countMessagesBySender.mockResolvedValue(0);
    findOperation.mockResolvedValue({ status: 'idle' });
    executions.claim.mockResolvedValue({
      job: {
        channelId: 'channel',
        executionConfig: { runtime: 'claude-code', share },
        id: 'job',
        leaseOwner: 'dispatcher',
        manifest: {
          cutoffSequence: 1,
          requestMessageId: 'message',
          requesterMemberId: 'visitor-member',
          self: { agentId: 'agt_shared', memberId: 'member', name: 'LobeVideo' },
          threadId: null,
          threadRootSequence: null,
        },
        operationId: 'op',
      },
      member: { agentId: 'agt_shared' },
      topic: { id: 'topic', senderId: 'visitor', userId: 'owner' },
    });
  });

  it('refuses the request at admission, so no opening acknowledges it', async () => {
    await coordinator().advance('channel');

    const deps = vi.mocked(openChannelReply).mock.calls[0][3]!;
    await expect(
      deps.admitShare!({
        agent: { id: 'agt_shared', name: 'LobeVideo', title: null },
        request: { content: 'Make a video' },
        requesterUserId: 'visitor',
        share,
      } as never),
    ).resolves.toBe(false);
  });

  it('fails the reply as a missing grant the visitor can ask the owner for, never running it', async () => {
    await coordinator().advance('channel');

    expect(execAgent).not.toHaveBeenCalled();
    expect(executions.retireReservation).toHaveBeenCalledWith('channel', 'job', {
      message: 'This shared Agent cannot run for visitors in its current setup',
      type: 'ShareHeterogeneousAgentUnsupported',
    });
  });

  it('runs on the owner’s device once the share grants it', async () => {
    findShare.mockResolvedValue({
      ...cliShare,
      shareConfig: { ...cliShare.shareConfig, deviceAccess: 'everyone' },
    });
    await coordinator().advance('channel');

    expect(execAgent.mock.calls[0][0].shareGate).toMatchObject({ canUseDevice: true });
  });
});
