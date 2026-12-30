import type { HeterogeneousProviderConfig } from '@lobechat/types';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';

import HeterogeneousAgentStatusCard from './HeterogeneousAgentStatusCard';

const { detectHeterogeneousAgentCommand, getClaudeAuthStatus } = vi.hoisted(() => ({
  detectHeterogeneousAgentCommand: vi.fn(),
  getClaudeAuthStatus: vi.fn(),
}));

vi.mock('@lobechat/const', () => ({
  isDesktop: true,
}));

vi.mock('@/features/HeterogeneousAgent/clientConfig', () => ({
  getHeterogeneousAgentClientConfig: (type: string) =>
    type === 'deepseek-harness'
      ? {
          icon: () => <span>DeepSeek Icon</span>,
          title: 'DeepSeek Harness',
        }
      : type === 'claude-code'
        ? {
            defaultCommand: 'claude',
            icon: () => <span>Claude Code Icon</span>,
            title: 'Claude Code',
          }
        : type === 'droid'
          ? {
              defaultCommand: 'droid',
              icon: () => <span>Factory Droid Icon</span>,
              title: 'Factory Droid',
            }
          : type === 'kimi-code'
            ? {
                defaultCommand: 'kimi',
                icon: () => <span>Kimi Code Icon</span>,
                title: 'Kimi Code',
              }
            : type === 'opencode'
              ? {
                  defaultCommand: 'opencode',
                  icon: () => <span>OpenCode Icon</span>,
                  title: 'OpenCode',
                }
              : type === 'copilot'
                ? {
                    defaultCommand: 'copilot',
                    icon: () => <span>GitHub Copilot Icon</span>,
                    title: 'GitHub Copilot',
                  }
                : type === 'pi'
                  ? {
                      defaultCommand: 'pi',
                      icon: () => <span>Pi Icon</span>,
                      title: 'Pi',
                    }
                  : {
                      defaultCommand: 'codex',
                      icon: () => <span>Codex Icon</span>,
                      title: 'Codex',
                    },
  isExternalAgentType: (type: string) => ['openclaw', 'hermes'].includes(type),
  isLocalRuntimeHeterogeneousType: (type: string) => type === 'deepseek-harness',
}));

vi.mock('@lobehub/ui', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const factories: ((original: typeof importOriginal) => unknown)[] = [
    async (importOriginal) => ({
      ...(await importOriginal<object>()),
      CopyButton: () => <button type="button">Copy</button>,
      Flexbox: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
      Icon: () => <span>Icon</span>,
      Input: ({
        onBlur,
        onChange,
        onKeyDown,
        placeholder,
        ref,
        value,
      }: {
        onBlur?: () => void;
        onChange?: (event: { target: { value: string } }) => void;
        onKeyDown?: (event: { key: string; preventDefault: () => void }) => void;
        placeholder?: string;
        ref?: React.Ref<HTMLInputElement>;
        value?: string;
      }) => (
        <input
          placeholder={placeholder}
          ref={ref}
          value={value}
          onBlur={onBlur}
          onChange={(event) => {
            onChange?.({ target: { value: event.target.value } });
          }}
          onKeyDown={(event) => {
            onKeyDown?.({ key: event.key, preventDefault: () => event.preventDefault() });
          }}
        />
      ),
      Tooltip: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
    }),
    async (importOriginal) => ({
      ...(await importOriginal<object>()),
      ActionIcon: ({
        'aria-label': ariaLabel,
        className,
        onClick,
      }: {
        'aria-label'?: string;
        'className'?: string;
        'onClick'?: () => void;
      }) => (
        <button aria-label={ariaLabel} className={className} type="button" onClick={onClick}>
          Refresh
        </button>
      ),
      Button: ({ children, onClick }: { children?: ReactNode; onClick?: () => void }) => (
        <button type="button" onClick={onClick}>
          {children}
        </button>
      ),
      Tag: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
      Text: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
    }),
  ];
  const merged: Record<string, unknown> = { ...actual };
  for (const factory of factories) {
    const part = (await factory(importOriginal)) as Record<string, unknown>;
    for (const [key, value] of Object.entries(part)) if (value !== actual[key]) merged[key] = value;
  }
  return merged;
});

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { name?: string }) =>
      (
        ({
          'heterogeneousStatus.account.label': 'Account',
          'heterogeneousStatus.command.edit': 'Edit command',
          'heterogeneousStatus.command.label': 'Command',
          'heterogeneousStatus.command.placeholder': 'Command name or absolute path',
          'heterogeneousStatus.detecting': `Detecting ${options?.name ?? ''} CLI`,
          'heterogeneousStatus.plan.label': 'Plan',
          'heterogeneousStatus.redetect': 'Re-detect',
          'heterogeneousStatus.unavailable': `${options?.name ?? ''} CLI is unavailable`,
        }) as Record<string, string>
      )[key] || key,
  }),
}));

vi.mock('@/features/Electron/HeterogeneousAgent/StatusGuide', () => ({
  default: ({ agentType }: { agentType?: string }) => (
    <div>{`${agentType ?? 'codex'} Install Guide`}</div>
  ),
}));

vi.mock('@/store/aiInfra', () => ({
  useAiInfraStore: (selector: (state: { builtinAiModelList: never[] }) => unknown) =>
    selector({ builtinAiModelList: [] }),
}));

vi.mock('@/services/electron/binary', () => ({
  binaryService: {
    detectHeterogeneousAgentCommand,
    getClaudeAuthStatus,
  },
}));

vi.mock('@/store/aiInfra/slices/aiProvider/selectors', () => ({
  aiProviderSelectors: { providerKeyVaults: () => () => ({ apiKey: 'configured' }) },
}));

describe('HeterogeneousAgentStatusCard', () => {
  it('shows the bundled runtime and provider-key state without probing a CLI', () => {
    render(
      <MemoryRouter>
        <HeterogeneousAgentStatusCard provider={{ type: 'deepseek-harness' }} />
      </MemoryRouter>,
    );

    expect(screen.getByText('DeepSeek Harness')).toBeInTheDocument();
    expect(screen.getByText('heterogeneousStatus.runtime.keyReady')).toBeInTheDocument();
    expect(detectHeterogeneousAgentCommand).not.toHaveBeenCalled();
  });

  it('shows the embedded Codex install guide when the CLI is unavailable', async () => {
    detectHeterogeneousAgentCommand.mockResolvedValue({ available: false });
    getClaudeAuthStatus.mockResolvedValue(null);

    const provider = {
      command: 'codex',
      type: 'codex',
    } satisfies HeterogeneousProviderConfig;

    render(
      <MemoryRouter>
        <HeterogeneousAgentStatusCard provider={provider} />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(detectHeterogeneousAgentCommand).toHaveBeenCalledWith({
        agentType: 'codex',
        command: 'codex',
      });
    });

    expect(screen.getByText('Codex CLI')).toBeInTheDocument();
    expect(screen.getByText('Codex CLI is unavailable')).toBeInTheDocument();
    expect(screen.getByText('codex Install Guide')).toBeInTheDocument();
    expect(screen.getByText('codex')).toBeInTheDocument();
    expect(screen.queryByDisplayValue('codex')).not.toBeInTheDocument();
  });

  it('detects Factory Droid and shows its install guide when unavailable', async () => {
    detectHeterogeneousAgentCommand.mockResolvedValue({ available: false });

    const provider = {
      command: 'droid',
      type: 'droid',
    } satisfies HeterogeneousProviderConfig;

    render(
      <MemoryRouter>
        <HeterogeneousAgentStatusCard provider={provider} />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(detectHeterogeneousAgentCommand).toHaveBeenCalledWith({
        agentType: 'droid',
        command: 'droid',
      });
    });

    expect(screen.getByText('Factory Droid CLI')).toBeInTheDocument();
    expect(screen.getByText('Factory Droid CLI is unavailable')).toBeInTheDocument();
    expect(screen.getByText('droid Install Guide')).toBeInTheDocument();
  });

  it('detects OpenCode and shows its install guide when unavailable', async () => {
    detectHeterogeneousAgentCommand.mockResolvedValue({ available: false });

    const provider = {
      command: 'opencode',
      type: 'opencode',
    } satisfies HeterogeneousProviderConfig;

    render(
      <MemoryRouter>
        <HeterogeneousAgentStatusCard provider={provider} />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(detectHeterogeneousAgentCommand).toHaveBeenCalledWith({
        agentType: 'opencode',
        command: 'opencode',
      });
    });

    expect(screen.getByText('OpenCode CLI')).toBeInTheDocument();
    expect(screen.getByText('OpenCode CLI is unavailable')).toBeInTheDocument();
    expect(screen.getByText('opencode Install Guide')).toBeInTheDocument();
  });

  it('detects Kimi Code and shows its install guide when unavailable', async () => {
    detectHeterogeneousAgentCommand.mockResolvedValue({ available: false });

    const provider = {
      command: 'kimi',
      type: 'kimi-code',
    } satisfies HeterogeneousProviderConfig;

    render(
      <MemoryRouter>
        <HeterogeneousAgentStatusCard provider={provider} />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(detectHeterogeneousAgentCommand).toHaveBeenCalledWith({
        agentType: 'kimi-code',
        command: 'kimi',
      });
    });

    expect(screen.getByText('Kimi Code CLI')).toBeInTheDocument();
    expect(screen.getByText('Kimi Code CLI is unavailable')).toBeInTheDocument();
    expect(screen.getByText('kimi-code Install Guide')).toBeInTheDocument();
  });

  it('detects Pi and shows its install guide when unavailable', async () => {
    detectHeterogeneousAgentCommand.mockResolvedValue({ available: false });

    const provider = {
      command: 'pi',
      type: 'pi',
    } satisfies HeterogeneousProviderConfig;

    render(
      <MemoryRouter>
        <HeterogeneousAgentStatusCard provider={provider} />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(detectHeterogeneousAgentCommand).toHaveBeenCalledWith({
        agentType: 'pi',
        command: 'pi',
      });
    });

    expect(screen.getByText('Pi CLI')).toBeInTheDocument();
    expect(screen.getByText('Pi CLI is unavailable')).toBeInTheDocument();
    expect(screen.getByText('pi Install Guide')).toBeInTheDocument();
  });

  it('detects GitHub Copilot and shows its install guide when unavailable', async () => {
    detectHeterogeneousAgentCommand.mockResolvedValue({ available: false });

    const provider = {
      command: 'copilot',
      type: 'copilot',
    } satisfies HeterogeneousProviderConfig;

    render(
      <MemoryRouter>
        <HeterogeneousAgentStatusCard provider={provider} />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(detectHeterogeneousAgentCommand).toHaveBeenCalledWith({
        agentType: 'copilot',
        command: 'copilot',
      });
    });

    expect(screen.getByText('GitHub Copilot CLI')).toBeInTheDocument();
    expect(screen.getByText('GitHub Copilot CLI is unavailable')).toBeInTheDocument();
    expect(screen.getByText('copilot Install Guide')).toBeInTheDocument();
  });

  it('shows the embedded Claude Code install guide when the CLI is unavailable', async () => {
    detectHeterogeneousAgentCommand.mockResolvedValue({ available: false });
    getClaudeAuthStatus.mockResolvedValue(null);

    const provider = {
      command: 'claude',
      type: 'claude-code',
    } satisfies HeterogeneousProviderConfig;

    render(
      <MemoryRouter>
        <HeterogeneousAgentStatusCard provider={provider} />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(detectHeterogeneousAgentCommand).toHaveBeenCalledWith({
        agentType: 'claude-code',
        command: 'claude',
      });
    });

    expect(screen.getByText('Claude Code CLI')).toBeInTheDocument();
    expect(screen.getByText('Claude Code CLI is unavailable')).toBeInTheDocument();
    expect(screen.getByText('claude-code Install Guide')).toBeInTheDocument();
  });

  it('detects and queries auth with the customized Claude command', async () => {
    detectHeterogeneousAgentCommand.mockResolvedValue({
      available: true,
      path: '/Users/test/bin/claude-alt',
      version: '2.1.118 (Claude Code)',
    });
    getClaudeAuthStatus.mockResolvedValue({
      apiProvider: 'firstParty',
      authMethod: 'claude.ai',
      email: 'test@example.com',
      loggedIn: true,
      subscriptionType: 'max',
    });

    const provider = {
      command: 'claude-alt',
      type: 'claude-code',
    } satisfies HeterogeneousProviderConfig;

    render(
      <MemoryRouter>
        <HeterogeneousAgentStatusCard provider={provider} />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(detectHeterogeneousAgentCommand).toHaveBeenCalledWith({
        agentType: 'claude-code',
        command: 'claude-alt',
      });
    });

    await waitFor(() => {
      expect(getClaudeAuthStatus).toHaveBeenCalledWith('claude-alt');
    });

    expect(screen.getByText('claude-alt')).toBeInTheDocument();
    expect(screen.getByText('Plan')).toBeInTheDocument();
    expect(screen.getByText('MAX')).toBeInTheDocument();
    expect(screen.getByText('test@example.com')).toBeInTheDocument();
  });

  it('hides the install guide when a customized command is unavailable', async () => {
    detectHeterogeneousAgentCommand.mockResolvedValue({ available: false });
    getClaudeAuthStatus.mockResolvedValue(null);

    const provider = {
      command: 'claude-alt',
      type: 'claude-code',
    } satisfies HeterogeneousProviderConfig;

    render(
      <MemoryRouter>
        <HeterogeneousAgentStatusCard provider={provider} />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText('Claude Code CLI is unavailable')).toBeInTheDocument();
    });

    expect(screen.queryByText('claude-code Install Guide')).not.toBeInTheDocument();
    expect(screen.getByText('claude-alt')).toBeInTheDocument();
  });

  it('reports the edited command through onCommandChange on blur', async () => {
    detectHeterogeneousAgentCommand.mockResolvedValue({ available: true });
    getClaudeAuthStatus.mockResolvedValue(null);
    const onCommandChange = vi.fn();

    const provider = {
      command: 'codex',
      type: 'codex',
    } satisfies HeterogeneousProviderConfig;

    render(
      <MemoryRouter>
        <HeterogeneousAgentStatusCard provider={provider} onCommandChange={onCommandChange} />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Edit command' }));

    const input = await screen.findByDisplayValue('codex');
    fireEvent.change(input, { target: { value: 'codex-alt' } });
    fireEvent.blur(input);

    await waitFor(() => {
      expect(onCommandChange).toHaveBeenCalledWith('codex-alt');
    });
  });

  it('keeps the command read-only until edit mode is activated', async () => {
    detectHeterogeneousAgentCommand.mockResolvedValue({ available: true });
    getClaudeAuthStatus.mockResolvedValue(null);

    const provider = {
      command: 'claude',
      type: 'claude-code',
    } satisfies HeterogeneousProviderConfig;

    render(
      <MemoryRouter>
        <HeterogeneousAgentStatusCard provider={provider} />
      </MemoryRouter>,
    );

    expect(await screen.findByText('claude')).toBeInTheDocument();
    expect(screen.queryByDisplayValue('claude')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Edit command' }));

    expect(await screen.findByDisplayValue('claude')).toBeInTheDocument();
  });
});
