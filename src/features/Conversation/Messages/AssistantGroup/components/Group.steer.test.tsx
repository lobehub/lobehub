/**
 * @vitest-environment happy-dom
 */
import { cleanup, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { LOADING_FLAT } from '@/const/message';
import type { AssistantContentBlock } from '@/types/index';

import Group from './Group';

let mockIsGenerating = false;
let waitingForModel = false;
let followUpBelow = false;
let mockCreatingIds = new Set<string>();
let mockOperations: { metadata: Record<string, unknown>; status: string }[] = [];

vi.mock('@/store/chat', () => ({
  useChatStore: (selector: (state: unknown) => unknown) => selector({}),
}));

vi.mock('@/store/chat/slices/operation/selectors', () => ({
  operationSelectors: {
    getOperationsByMessage: () => () => mockOperations,
  },
}));

// Keeps the AgentCouncil render chain, out of scope here, from loading.
vi.mock('../../AgentCouncil/components/CouncilList', () => ({ default: () => null }));

vi.mock('../../../store', () => ({
  messageStateSelectors: {
    isAssistantGroupItemGenerating: () => () => mockIsGenerating,
    isMessageCollapsed: () => () => false,
    isMessageCreating: (id: string) => () => mockCreatingIds.has(id),
    isMessageGenerating: () => () => mockIsGenerating,
  },
  useConversationStore: (selector: (state: unknown) => unknown) => selector({ dbMessages: [] }),
}));

vi.mock('./useTurnFollowUp', () => ({
  useHasFollowUpBelow: (id: string, latest: boolean) => id === 'group-1' && latest && followUpBelow,
  useIsTurnHandingOff: () => false,
}));

vi.mock('./SteerMessage', () => ({
  default: ({ id }: { id: string }) => <div data-id={id} data-testid="steer-message" />,
}));

vi.mock('./CollapsedMessage', () => ({ CollapsedMessage: () => null }));

vi.mock('./WorkflowCollapse', () => ({
  default: ({ workflowChromeComplete }: { workflowChromeComplete?: boolean }) => (
    <div data-chrome-complete={String(!!workflowChromeComplete)} data-testid="workflow-segment" />
  ),
}));

vi.mock('./WorkflowExpandedList', () => ({ default: () => null }));

vi.mock('./ProcessFold', () => ({
  default: ({
    children,
    stepCount,
  }: {
    children?: ReactNode;
    durationText?: string;
    stepCount: number;
  }) => (
    <div data-step-count={stepCount} data-testid="process-fold">
      {children}
    </div>
  ),
}));

vi.mock('./GroupItem', () => ({
  default: ({ id }: { id: string }) => (
    <div data-block={JSON.stringify({ id })} data-testid="answer-segment" />
  ),
}));

vi.mock('@/features/Conversation/Messages/components/ContentLoading', () => ({
  default: () => null,
}));

vi.mock('@/store/chat/selectors', () => ({
  operationSelectors: {
    getModelWaitByMessages: (ids: string[]) => () =>
      waitingForModel && ids.includes('a2') ? { stage: 'stream_idle', startedAt: 123 } : undefined,
  },
}));

const blk = (p: Partial<AssistantContentBlock> & { id: string }): AssistantContentBlock =>
  ({ content: '', ...p }) as AssistantContentBlock;

describe('Group steered continuations', () => {
  afterEach(() => {
    cleanup();
    mockIsGenerating = false;
    waitingForModel = false;
    followUpBelow = false;
    mockCreatingIds = new Set();
    mockOperations = [];
  });

  const chain1 = [
    blk({
      content: 'Looking into it.',
      id: 'a1',
      tools: [{ apiName: 'search', id: 't1' } as any],
    }),
    blk({ content: 'Turn one answer.', id: 'a2' }),
  ];
  const chain2 = [
    blk({ content: '', id: 'b1', tools: [{ apiName: 'readFile', id: 't2' } as any] }),
    blk({ content: 'Final answer.', id: 'b2' }),
  ];

  it('shows a stalled block’s wait notice only while no follow-up is below its group', () => {
    waitingForModel = true;
    mockIsGenerating = true;
    const group = () => <Group isLatestItem blocks={chain1} id="group-1" messageIndex={0} />;
    const view = render(group());
    expect(screen.getByRole('status')).toBeTruthy();

    followUpBelow = true;
    view.unmount();
    render(group());
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.getAllByTestId('answer-segment')).toHaveLength(2);
  });

  it('renders steer bubbles inline between chains while streaming', () => {
    mockIsGenerating = true;

    const { container } = render(
      <Group
        isLatestItem
        blocks={chain1}
        continuations={[{ blocks: chain2, id: 'group-2', steerUserId: 'steer-1' }]}
        id="group-1"
        messageIndex={0}
      />,
    );

    const sequence = Array.from(container.querySelectorAll('[data-testid]')).map((node) =>
      node.getAttribute('data-testid'),
    );
    expect(sequence).toEqual([
      'answer-segment',
      'answer-segment',
      'steer-message',
      'answer-segment',
      'answer-segment',
    ]);
    expect(screen.getByTestId('steer-message').getAttribute('data-id')).toBe('steer-1');
    expect(screen.queryByTestId('process-fold')).not.toBeInTheDocument();
  });

  it('retains the streamed answers and the steer bubble when both processes fold', () => {
    mockIsGenerating = true;
    // A single short line counts as tool progress until the run ends.
    // Stream a separate answer after a settled tool, then finish its last line.
    const result = blk({
      id: 'b1',
      tools: [{ apiName: 'readFile', id: 't2', result: { content: 'done' } } as any],
    });
    const turn = () => (
      <Group
        enableProcessFold
        isLatestItem
        blocks={chain1}
        id="group-1"
        messageIndex={0}
        continuations={[
          {
            blocks: [
              result,
              blk({
                content: mockIsGenerating ? '## Result\nComplete' : '## Result\nComplete.',
                id: 'b2',
              }),
            ],
            id: 'group-2',
            steerUserId: 'steer-1',
          },
        ]}
      />
    );
    const { rerender } = render(turn());
    const answers = screen.getAllByTestId('answer-segment');
    const steer = screen.getByTestId('steer-message');
    mockIsGenerating = false;
    rerender(turn());
    expect(screen.getAllByTestId('process-fold')).toHaveLength(2);
    expect(screen.getByTestId('steer-message')).toBe(steer);
    expect(screen.getAllByTestId('answer-segment')[1]).toBe(answers[1]);
    expect(screen.getAllByTestId('answer-segment')[3]).toBe(answers[3]);
  });

  it('folds each turn separately and keeps every turn’s final answer outside its fold', () => {
    mockOperations = [];

    const { container } = render(
      <Group
        enableProcessFold
        isLatestItem
        blocks={chain1}
        continuations={[{ blocks: chain2, id: 'group-2', steerUserId: 'steer-1' }]}
        id="group-1"
        messageIndex={0}
      />,
    );

    const folds = screen.getAllByTestId('process-fold');
    expect(folds.map((fold) => fold.getAttribute('data-step-count'))).toEqual(['2', '2']);

    const steer = screen.getByTestId('steer-message');
    expect(
      folds[0]!.compareDocumentPosition(steer) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      steer.compareDocumentPosition(folds[1]!) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(folds.some((fold) => fold.contains(steer))).toBe(false);

    const idsIn = (root: Element) =>
      Array.from(root.querySelectorAll('[data-testid="answer-segment"]')).map(
        (node) => JSON.parse(node.getAttribute('data-block') || '{}').id,
      );
    expect(idsIn(folds[0]!)).toEqual(['a1']);
    expect(idsIn(folds[1]!)).toEqual(['b1']);

    // A queued follow-up is only sent after the turn it follows has finished,
    // so that turn's answer is a real reply and must stay readable, sitting
    // between its own fold and the steer bubble.
    const sequence = Array.from(container.querySelectorAll('[data-testid]'))
      .filter((node) => !folds.some((fold) => fold !== node && fold.contains(node)))
      .map((node) =>
        node.getAttribute('data-testid') === 'answer-segment'
          ? JSON.parse(node.getAttribute('data-block') || '{}').id
          : node.getAttribute('data-testid'),
      );
    expect(sequence).toEqual(['process-fold', 'a2', 'steer-message', 'process-fold', 'b2']);
  });

  it('folds the whole of an earlier turn that stopped on a tool call', () => {
    mockOperations = [];

    render(
      <Group
        enableProcessFold
        isLatestItem
        blocks={[chain1[0]!]}
        continuations={[{ blocks: chain2, id: 'group-2', steerUserId: 'steer-1' }]}
        id="group-1"
        messageIndex={0}
      />,
    );

    const folds = screen.getAllByTestId('process-fold');
    expect(folds).toHaveLength(2);
    expect(
      Array.from(folds[0]!.querySelectorAll('[data-testid="answer-segment"]')).map(
        (node) => JSON.parse(node.getAttribute('data-block') || '{}').id,
      ),
    ).toEqual(['a1']);
  });

  it('keeps the loading placeholder of a continuation that is still being created', () => {
    mockCreatingIds = new Set(['pending-assistant']);

    const { container } = render(
      <Group
        enableProcessFold
        isLatestItem
        blocks={chain1}
        id="group-1"
        messageIndex={0}
        continuations={[
          {
            blocks: [blk({ content: LOADING_FLAT, id: 'pending-assistant' })],
            id: 'pending-assistant',
            steerUserId: 'steer-1',
          },
        ]}
      />,
    );

    const ids = Array.from(container.querySelectorAll('[data-testid="answer-segment"]')).map(
      (node) => JSON.parse(node.getAttribute('data-block') || '{}').id,
    );
    expect(ids).toContain('pending-assistant');
    expect(screen.queryByTestId('process-fold')).not.toBeInTheDocument();
  });

  it('skips the fold for a continuation whose whole output is the final answer', () => {
    mockOperations = [];

    render(
      <Group
        enableProcessFold
        isLatestItem
        blocks={chain1}
        id="group-1"
        messageIndex={0}
        continuations={[
          {
            blocks: [blk({ content: 'Final answer.', id: 'b2' })],
            id: 'group-2',
            steerUserId: 'steer-1',
          },
        ]}
      />,
    );

    const folds = screen.getAllByTestId('process-fold');
    expect(folds).toHaveLength(1);
    expect(folds[0]!.getAttribute('data-step-count')).toBe('2');
    expect(screen.getByTestId('steer-message')).toBeInTheDocument();
  });

  it('marks earlier steered chain workflow chrome complete while the continuation streams', () => {
    mockIsGenerating = true;
    const done = (id: string) =>
      ({ apiName: 'command_execution', id, result: { content: 'ok' } }) as any;

    render(
      <Group
        isLatestItem
        blocks={[blk({ content: '', id: 'a1', tools: [done('t1'), done('t2')] })]}
        id="group-1"
        messageIndex={0}
        continuations={[
          {
            blocks: [
              blk({
                content: '',
                id: 'b1',
                tools: [done('t3'), { apiName: 'command_execution', id: 't4' } as any],
              }),
            ],
            id: 'group-2',
            steerUserId: 'steer-1',
          },
        ]}
      />,
    );

    const workflows = screen.getAllByTestId('workflow-segment');
    expect(workflows.map((node) => node.getAttribute('data-chrome-complete'))).toEqual([
      'true',
      'false',
    ]);
  });
});
