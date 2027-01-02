/**
 * @vitest-environment happy-dom
 */
import type {
  InboundWebhookBranchItem,
  InboundWebhookBranchTargetItem,
  InboundWebhookItem,
} from '@lobechat/types';
import { cleanup, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { WebhookDeliveryCell } from './cells';

vi.mock('@/features/Workspace/WorkspaceLink', () => ({
  default: ({ children, to }: { children: ReactNode; to: string }) => <a href={to}>{children}</a>,
}));
vi.mock('@/hooks/useChannelsEnabled', () => ({ useChannelsEnabled: () => true }));

const HIDDEN = 'webhook.route.target.hidden';
const TOPIC_ONLY = 'webhook.delivery.topic';

const target = (
  patch: Partial<InboundWebhookBranchTargetItem> = {},
): InboundWebhookBranchTargetItem => ({
  channelId: 'chn_1',
  channelTitle: 'Builds',
  id: 'tg_1',
  instructions: '',
  projectId: null,
  threadId: null,
  threadTitle: null,
  ...patch,
});

const elseBranch = (
  targets: InboundWebhookBranchTargetItem[],
  enabled = true,
): InboundWebhookBranchItem => ({
  condition: '',
  enabled,
  fallback: true,
  id: 'br_else',
  targets,
});

const renderCell = (patch: Partial<InboundWebhookItem>) =>
  render(
    <WebhookDeliveryCell
      item={
        {
          agent: { avatar: null, backgroundColor: null, id: 'agt_1', title: 'Helper' },
          channel: null,
          source: { autoApprove: false, kind: 'generic', topicMode: 'new' },
          topic: null,
          ...patch,
        } as InboundWebhookItem
      }
    />,
  );

afterEach(cleanup);

describe('WebhookDeliveryCell', () => {
  it('links the creator to their direct Channel', () => {
    renderCell({ branches: [elseBranch([target({ isDirect: true })])] });
    expect(screen.getByRole('link', { name: 'webhook.route.target.direct' })).toBeInTheDocument();
    expect(screen.queryByText(HIDDEN)).toBeNull();
  });

  it('tells another member it posts to a Channel they are not in', () => {
    renderCell({ hiddenRouteCount: 1 });
    expect(screen.getByText(HIDDEN)).toBeInTheDocument();
    expect(screen.queryByText(TOPIC_ONLY)).toBeNull();
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.queryByText(/^\+/)).toBeNull();
  });

  it('counts the other Channels when the member is in none of them', () => {
    renderCell({ hiddenRouteCount: 3 });
    expect(screen.getByText(HIDDEN)).toBeInTheDocument();
    expect(screen.getByText('+2')).toBeInTheDocument();
  });

  it('adds the Channels the member is not in to the ones after the first and skips paused targets', () => {
    renderCell({
      branches: [
        elseBranch([target(), target({ channelId: 'chn_2', enabled: false, id: 'tg_2' })]),
      ],
      hiddenRouteCount: 2,
    });
    expect(screen.getByRole('link')).toHaveAttribute('href', '/channels/chn_1');
    expect(screen.getByText('+2')).toBeInTheDocument();
    expect(screen.queryByText(HIDDEN)).toBeNull();
  });

  it('names the hidden Channel when the only visible branch is paused', () => {
    renderCell({ branches: [elseBranch([target()], false)], hiddenRouteCount: 1 });
    expect(screen.getByText(HIDDEN)).toBeInTheDocument();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('says results stay in the Topic when every branch or target is paused', () => {
    renderCell({ branches: [elseBranch([target({ enabled: false })])] });
    expect(screen.getByText(TOPIC_ONLY)).toBeInTheDocument();
  });

  it('deduplicates the same Channel reused across multiple piecewise branches', () => {
    renderCell({
      branches: [
        {
          condition: 'Urgent paid user ticket',
          enabled: true,
          id: 'br_1',
          targets: [
            {
              channelId: 'chn_support',
              channelTitle: 'Support',
              id: 'tg_1',
              instructions: 'Urgent card',
              projectId: null,
              threadId: null,
              threadTitle: null,
            },
            {
              channelId: 'chn_oncall',
              channelTitle: 'Oncall',
              id: 'tg_2',
              instructions: '',
              projectId: null,
              threadId: null,
              threadTitle: null,
            },
          ],
        },
        {
          condition: 'Regular feedback',
          enabled: true,
          id: 'br_2',
          targets: [
            {
              channelId: 'chn_support',
              channelTitle: 'Support',
              id: 'tg_3',
              instructions: 'Normal summary',
              projectId: null,
              threadId: null,
              threadTitle: null,
            },
          ],
        },
        {
          condition: '',
          enabled: true,
          fallback: true,
          id: 'br_else',
          targets: [],
        },
      ],
    });
    expect(screen.getByRole('link')).toHaveAttribute('href', '/channels/chn_support');
    expect(screen.getByText('+1')).toBeInTheDocument();
  });
});
