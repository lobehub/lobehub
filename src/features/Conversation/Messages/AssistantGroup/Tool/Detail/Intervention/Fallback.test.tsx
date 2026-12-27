/**
 * @vitest-environment happy-dom
 */
import { registerBuiltinToolCopies } from '@lobechat/builtin-tools/toolCopy';
import type { BuiltinInterventionProps } from '@lobechat/types';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import FallbackIntervention from './Fallback';
import Intervention from './index';

const { submitHeteroIntervention } = vi.hoisted(() => ({
  submitHeteroIntervention: vi.fn(),
}));

const metaMap: Record<string, { avatar?: string; title?: string }> = {
  'calculator': { title: 'Calculator' },
  'lobe-activator': { avatar: '🛠', title: 'Tools & Skills Activator' },
  'search': { title: 'Web Search' },
};

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { count?: number; defaultValue?: string; name?: string }) =>
      (
        ({
          'builtins.lobe-activator.apiName.activateTools': 'Activate Tools',
          'builtins.lobe-activator.title': 'Tools & Skills Activator',
          'edit': 'Edit',
        }) as Record<string, string>
      )[key] ||
      (key === 'tool.intervention.viewParameters'
        ? `View parameters (${options?.count ?? 0})`
        : key === 'connector.account.usingAccount'
          ? `Account: ${options?.name}`
          : options?.defaultValue || key),
  }),
}));

vi.mock('@lobechat/builtin-tools/interventions', () => ({
  getBuiltinIntervention: (identifier?: string, apiName?: string) => {
    if (identifier === 'gated' && apiName === 'review') {
      return ({ onApprovalBlockedChange }: BuiltinInterventionProps) => (
        <>
          <button type="button" onClick={() => onApprovalBlockedChange?.(true)}>
            block
          </button>
          <button type="button" onClick={() => onApprovalBlockedChange?.(false)}>
            release
          </button>
        </>
      );
    }
    if (identifier !== 'devin' || apiName !== 'askUserQuestion') return;

    return ({ onInteractionAction }: BuiltinInterventionProps) => (
      <button
        data-testid="devin-permission-option"
        type="button"
        onClick={() =>
          void onInteractionAction?.({
            payload: { 'Allow Devin to continue?': 'allow-once' },
            type: 'submit',
          })
        }
      >
        Allow once
      </button>
    );
  },
}));

vi.mock('../../../../../hooks/useConversationResourceAccess', () => ({
  useConversationResourceAccess: () => ({ canUseResource: true }),
}));

vi.mock('@/store/tool/selectors', () => ({
  toolSelectors: {
    getMetaById: (id: string) => () => metaMap[id],
  },
}));

vi.mock('@/store/tool', () => ({
  pluginHelpers: {
    getPluginTitle: (meta?: { title?: string }) => meta?.title,
  },
  useToolStore: (selector: (state: unknown) => unknown) => selector({}),
}));

const accountNames: Record<string, string> = { lnk_work: 'work@acme.com' };

vi.mock('@/store/tool/slices/connector', () => ({
  connectorSelectors: {
    // Names resolve only on the connector the call runs on, for the agent that ran it
    connectorLinkNameForTool: (identifier: string, linkId: string, agentId?: string) => () =>
      identifier === 'mail' && agentId === 'agt_mail' ? accountNames[linkId] : undefined,
  },
}));

vi.mock('@/store/chat', () => ({
  useChatStore: (selector: (state: unknown) => unknown) =>
    selector({
      runQuestionSubmission: vi.fn(),
    }),
}));

vi.mock('./useStagedArguments', () => ({
  useStagedArguments: () => ({ getStagedArguments: vi.fn(), stageArguments: vi.fn() }),
}));

vi.mock('@/store/user', () => ({
  useUserStore: (selector: (state: unknown) => unknown) => selector({}),
}));

vi.mock('@/store/user/selectors', () => ({
  toolInterventionSelectors: {
    approvalMode: () => 'manual',
  },
}));

vi.mock('../../../../../store', () => ({
  dataSelectors: {
    getDbMessageById: () => () => undefined,
  },
  useConversationStore: (
    selector: (state: {
      cancelToolInteraction: ReturnType<typeof vi.fn>;
      context: { agentId: string };
      dbMessages: unknown[];
      skipToolInteraction: ReturnType<typeof vi.fn>;
      submitHeteroIntervention: typeof submitHeteroIntervention;
      submitToolInteraction: ReturnType<typeof vi.fn>;
    }) => unknown,
  ) =>
    selector({
      cancelToolInteraction: vi.fn(),
      context: { agentId: 'agt_mail' },
      dbMessages: [],
      skipToolInteraction: vi.fn(),
      submitHeteroIntervention,
      submitToolInteraction: vi.fn(),
    }),
}));

vi.mock('../Arguments', () => ({
  default: ({ arguments: args }: { arguments?: string }) => <pre>{args}</pre>,
}));

vi.mock('./ApprovalActions', () => ({
  default: ({ approveDisabled }: { approveDisabled?: boolean }) => (
    <div data-approve-disabled={String(!!approveDisabled)} data-testid="approval-actions">
      approval-actions
    </div>
  ),
}));

vi.mock('./KeyValueEditor', () => ({
  default: () => <div>editor</div>,
}));

describe('FallbackIntervention', () => {
  it('shows requested tool names for activateTools interventions', () => {
    render(
      <FallbackIntervention
        apiName="activateTools"
        assistantGroupId="assistant-group-1"
        id="message-1"
        identifier="lobe-activator"
        requestArgs='{"identifiers":["search","calculator"]}'
        toolCallId="tool-call-1"
      />,
    );

    expect(
      screen.getByText('Tools & Skills Activator → Activate Tools (Web Search, Calculator)'),
    ).toBeInTheDocument();
  });

  it('names a call by the copy its tool registered, not by its raw names', () => {
    registerBuiltinToolCopies({
      'downstream-tool': {
        'en-US': {
          apis: { execute: { action: 'Run SQL', running: 'Running SQL', settled: 'Ran SQL' } },
          title: 'Downstream tool',
        },
      },
    });
    render(
      <FallbackIntervention
        apiName="execute"
        assistantGroupId="assistant-group-1"
        id="message-1"
        identifier="downstream-tool"
        requestArgs={JSON.stringify({ description: 'Create a companies table', sql: 'CREATE …' })}
        toolCallId="tool-call-1"
      />,
    );

    expect(screen.getByText('Downstream tool → Run SQL')).toBeInTheDocument();
    // The parameters are collapsed, so what the call does has to be on the card itself.
    expect(screen.getByText('Create a companies table')).toBeInTheDocument();
  });

  it('shows the activation reason for activateTools interventions', () => {
    const reason = 'I need lobe-agent tools to create and manage the requested task list.';

    render(
      <FallbackIntervention
        apiName="activateTools"
        assistantGroupId="assistant-group-1"
        id="message-1"
        identifier="lobe-activator"
        requestArgs={JSON.stringify({ identifiers: ['search'], reason })}
        toolCallId="tool-call-1"
      />,
    );

    expect(screen.getByText(reason)).toBeInTheDocument();
  });

  // Parameters start collapsed, so approving a connector call must name the
  // account it acts as without expanding them.
  it('names the account a multi-account connector call will use', () => {
    render(
      <FallbackIntervention
        apiName="send_email"
        assistantGroupId="assistant-group-1"
        id="message-1"
        identifier="mail"
        requestArgs={JSON.stringify({ link_id: 'lnk_work', to: 'a@b.c' })}
        toolCallId="tool-call-1"
      />,
    );

    expect(screen.getByText('Account: work@acme.com')).toBeInTheDocument();
  });

  it('adds no account line when the id names no known account', () => {
    render(
      <FallbackIntervention
        apiName="send_email"
        assistantGroupId="assistant-group-1"
        id="message-1"
        identifier="mail"
        requestArgs={JSON.stringify({ link_id: 'lnk_gone' })}
        toolCallId="tool-call-1"
      />,
    );

    expect(screen.queryByText(/^Account:/)).not.toBeInTheDocument();
  });

  it('renders URL avatars as images instead of visible text', () => {
    const iconUrl = 'https://example.com/icon.png';
    metaMap.search.avatar = iconUrl;

    render(
      <FallbackIntervention
        apiName="search"
        assistantGroupId="assistant-group-1"
        id="message-1"
        identifier="search"
        requestArgs="{}"
        toolCallId="tool-call-1"
      />,
    );

    expect(screen.queryByText(iconUrl)).not.toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Web Search' })).toHaveAttribute('src', iconUrl);
  });
});

describe('heterogeneous custom intervention', () => {
  it('routes a Devin permission option ID through submitHeteroIntervention', async () => {
    render(
      <Intervention
        apiName="askUserQuestion"
        id="message-devin-permission"
        identifier="devin"
        requestArgs='{"questions":[{"question":"Allow Devin to continue?","options":[{"id":"allow-once","label":"Allow once"}]}]}'
        toolCallId="devin-permission-1"
      />,
    );

    fireEvent.click(screen.getByTestId('devin-permission-option'));

    await waitFor(() => {
      expect(submitHeteroIntervention).toHaveBeenCalledWith('message-devin-permission', 'submit', {
        'Allow Devin to continue?': 'allow-once',
      });
    });
  });
});

describe('approval-mode builtin intervention', () => {
  it('holds the approve action while the intervention blocks approval', () => {
    render(
      <Intervention
        apiName="review"
        id="message-gated"
        identifier="gated"
        requestArgs="{}"
        toolCallId="gated-1"
      />,
    );
    const actions = screen.getByTestId('approval-actions');
    expect(actions).toHaveAttribute('data-approve-disabled', 'false');

    fireEvent.click(screen.getByText('block'));
    expect(actions).toHaveAttribute('data-approve-disabled', 'true');

    fireEvent.click(screen.getByText('release'));
    expect(actions).toHaveAttribute('data-approve-disabled', 'false');
  });
});
