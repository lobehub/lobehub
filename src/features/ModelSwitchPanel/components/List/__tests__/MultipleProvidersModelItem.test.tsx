/**
 * @vitest-environment happy-dom
 */
import { fireEvent, render, screen } from '@testing-library/react';
import type { CSSProperties, HTMLAttributes, ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';

import type * as ModelSelectModule from '@/components/ModelSelect';

import { MultipleProvidersModelItem } from '../MultipleProvidersModelItem';

vi.mock('@lobehub/ui', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const factories: ((original: typeof importOriginal) => unknown)[] = [
    async (importOriginal) => ({
      ...(await importOriginal<object>()),
      DropdownMenuGroup: ({ children }: { children: ReactNode }) => <div>{children}</div>,
      DropdownMenuGroupLabel: ({ children }: { children: ReactNode }) => <div>{children}</div>,
      DropdownMenuItem: ({
        children,
        disabled,
        onClick,
      }: {
        children: ReactNode;
        disabled?: boolean;
        onClick?: () => void;
      }) => (
        <button aria-disabled={disabled} onClick={onClick}>
          {children}
        </button>
      ),
      DropdownMenuItemIcon: ({ children }: { children: ReactNode }) => <span>{children}</span>,
      DropdownMenuItemLabel: ({ children }: { children: ReactNode }) => <span>{children}</span>,
      DropdownMenuPopup: ({ children, className }: { children: ReactNode; className?: string }) => (
        <div className={className}>{children}</div>
      ),
      DropdownMenuPortal: ({ children }: { children: ReactNode }) => <>{children}</>,
      DropdownMenuPositioner: ({ children }: { children: ReactNode }) => <div>{children}</div>,
      DropdownMenuSubmenuRoot: ({ children }: { children: ReactNode }) => <div>{children}</div>,
      DropdownMenuSubmenuTrigger: ({
        children,
        className,
        onClick,
        style,
        ...rest
      }: HTMLAttributes<HTMLDivElement>) => (
        <div
          aria-disabled={rest['aria-disabled']}
          className={className}
          data-testid="row-trigger"
          style={style}
          onClick={onClick}
        >
          {children}
        </div>
      ),
      Tooltip: ({ children, title }: { children: ReactNode; title: string }) => (
        <span data-testid={`tooltip-${title}`}>{children}</span>
      ),
    }),
    () => ({
      Avatar: () => <span />,
      Tag: ({ children }: { children: ReactNode }) => <span>{children}</span>,
      Text: ({ children }: { children: ReactNode }) => <span>{children}</span>,
    }),
    async (importOriginal) => ({
      ...((await importOriginal()) as Record<string, unknown>),
      createStaticStyles: () => ({
        container: 'container',
        detailPopup: 'detailPopup',
        dropdownMenu: 'dropdownMenu',
        tag: 'tag',
        token: 'token',
      }),
      cx: (...classNames: Array<string | undefined>) => classNames.filter(Boolean).join(' '),
      useResponsive: () => ({ mobile: false }),
    }),
  ];
  const merged: Record<string, unknown> = { ...actual };
  for (const factory of factories) {
    const part = (await factory(importOriginal)) as Record<string, unknown>;
    for (const [key, value] of Object.entries(part)) if (value !== actual[key]) merged[key] = value;
  }
  return merged;
});

vi.mock('@lobehub/icons', () => ({
  LobeHub: { Morden: () => <span /> },
}));

vi.mock('@/components/LobeIcons', () => ({
  ModelIcon: () => <span />,
  ProviderIcon: () => <span />,
}));

vi.mock('@/components/ModelSelect', () => ({
  ModelItemRender: ({
    displayName,
    proBadgeLabel,
    style,
  }: {
    displayName: string;
    proBadgeLabel?: string;
    style?: CSSProperties;
  }) => (
    <div data-testid="model-item" style={style}>
      {displayName}
      {proBadgeLabel && <span data-testid="model-pro-badge">{proBadgeLabel}</span>}
    </div>
  ),
  ProviderItemRender: ({ name }: { name: string }) => <div>{name}</div>,
}));

vi.mock('../../ModelDetailPanel', () => ({
  default: ({ model, provider }: { model: string; provider: string }) => (
    <div data-testid="model-detail-panel">
      {provider}/{model}
    </div>
  ),
}));

describe('MultipleProvidersModelItem', () => {
  it('renders the audio capability tag from flattened model abilities', async () => {
    const { ModelItemRender } = await vi.importActual<typeof ModelSelectModule>(
      '@/components/ModelSelect',
    );

    render(<ModelItemRender audio id="gemini-audio" />);

    expect(screen.getByTestId('tooltip-ModelSelect.featureTag.audio')).toBeInTheDocument();
  });

  it('keeps spread model card fields off the DOM', async () => {
    const { ModelItemRender } = await vi.importActual<typeof ModelSelectModule>(
      '@/components/ModelSelect',
    );
    const modelCardProps = {
      id: 'deepseek-v3',
      knowledgeCutoff: '2025-01',
      reasoning: true,
      search: true,
      structuredOutput: true,
    };

    const { container } = render(<ModelItemRender {...modelCardProps} />);

    for (const attr of ['reasoning', 'search', 'structuredoutput', 'knowledgecutoff']) {
      expect(container.querySelector(`[${attr}]`)).toBeNull();
    }
  });

  it('renders model detail panel even when info tags are hidden', () => {
    render(
      <MultipleProvidersModelItem
        activeKey="lobehub/gpt-5.4"
        newLabel="new"
        data={{
          displayName: 'GPT-5.4',
          model: {
            abilities: {},
            displayName: 'GPT-5.4',
            id: 'gpt-5.4',
          } as any,
          providers: [
            { id: 'lobehub', name: 'LobeHub' },
            { id: 'openai', name: 'OpenAI' },
          ],
        }}
        onClose={vi.fn()}
        onModelChange={vi.fn()}
      />,
    );

    expect(screen.getByTestId('model-detail-panel')).toHaveTextContent('lobehub/gpt-5.4');
    expect(screen.getByText('ModelSwitchPanel.useModelFrom')).toBeInTheDocument();
  });

  it('uses the restricted handler when the default provider is restricted', () => {
    const onClose = vi.fn();
    const onModelChange = vi.fn();
    const onRestrictedModelClick = vi.fn();

    render(
      <MultipleProvidersModelItem
        activeKey="anthropic/claude-opus-4-7"
        getRestrictedLabel={() => 'pro'}
        newLabel="new"
        data={{
          displayName: 'Claude Opus 4.7',
          model: {
            abilities: {},
            displayName: 'Claude Opus 4.7',
            id: 'claude-opus-4-7',
          } as any,
          providers: [
            { id: 'lobehub', name: 'LobeHub' },
            { id: 'anthropic', name: 'Anthropic' },
          ],
        }}
        isModelRestricted={(modelId, providerId) =>
          modelId === 'claude-opus-4-7' && providerId === 'lobehub'
        }
        onClose={onClose}
        onModelChange={onModelChange}
        onRestrictedModelClick={onRestrictedModelClick}
      />,
    );

    fireEvent.click(screen.getByText('Claude Opus 4.7'));

    expect(onRestrictedModelClick).toHaveBeenCalledTimes(1);
    expect(onRestrictedModelClick).toHaveBeenCalledWith('claude-opus-4-7', 'lobehub');
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onModelChange).not.toHaveBeenCalled();
    expect(screen.getByTestId('model-pro-badge')).toHaveTextContent('pro');
  });

  it.each([
    { name: 'every provider is restricted', restrictedProviders: ['lobehub', 'anthropic'] },
    { name: 'another provider is available', restrictedProviders: ['lobehub'] },
  ])('dims the row content only when $name', ({ restrictedProviders }) => {
    render(
      <MultipleProvidersModelItem
        activeKey=""
        getRestrictedLabel={() => 'plus'}
        isModelRestricted={(_, providerId) => restrictedProviders.includes(providerId)}
        newLabel="new"
        data={{
          displayName: 'Claude Opus 4.7',
          model: { abilities: {}, displayName: 'Claude Opus 4.7', id: 'claude-opus-4-7' } as any,
          providers: [
            { id: 'lobehub', name: 'LobeHub' },
            { id: 'anthropic', name: 'Anthropic' },
          ],
        }}
        onClose={vi.fn()}
        onModelChange={vi.fn()}
      />,
    );

    const dimmed = restrictedProviders.length === 2;
    expect(screen.getByTestId('model-item').style.opacity).toBe(dimmed ? '0.5' : '');
    // Still clickable for the upsell: a restricted row is never marked inert.
    expect(screen.getByTestId('row-trigger')).not.toHaveAttribute('aria-disabled');
  });

  it('should only change the model when the before-select guard approves', async () => {
    const onModelChange = vi.fn();
    const onBeforeModelSelect = vi.fn().mockResolvedValue(false);

    render(
      <MultipleProvidersModelItem
        activeKey=""
        newLabel="new"
        data={{
          displayName: 'Claude Opus 4.8',
          model: {
            abilities: {},
            displayName: 'Claude Opus 4.8',
            id: 'claude-opus-4-8',
          } as any,
          providers: [{ id: 'lobehub', name: 'LobeHub' }],
        }}
        onBeforeModelSelect={onBeforeModelSelect}
        onClose={vi.fn()}
        onModelChange={onModelChange}
      />,
    );

    fireEvent.click(screen.getByText('Claude Opus 4.8'));

    expect(onBeforeModelSelect).toHaveBeenCalledWith('claude-opus-4-8', 'lobehub');
    await vi.waitFor(() => expect(onModelChange).not.toHaveBeenCalled());
  });

  describe('disabled models', () => {
    const data = {
      displayName: 'Claude Opus 4.7',
      model: { abilities: {}, displayName: 'Claude Opus 4.7', id: 'claude-opus-4-7' } as any,
      providers: [
        { id: 'lobehub', name: 'LobeHub' },
        { id: 'anthropic', name: 'Anthropic' },
      ],
    };
    const reason = 'Ask your workspace admin';

    it('keeps the row inert and explains why when the default provider is disabled', () => {
      const onClose = vi.fn();
      const onModelChange = vi.fn();
      const onRestrictedModelClick = vi.fn();

      render(
        <MultipleProvidersModelItem
          activeKey=""
          data={data}
          getDisabledReason={(_, providerId) => (providerId === 'lobehub' ? reason : undefined)}
          newLabel="new"
          onClose={onClose}
          onModelChange={onModelChange}
          onRestrictedModelClick={onRestrictedModelClick}
        />,
      );

      fireEvent.click(screen.getByText('Claude Opus 4.7'));

      expect(onModelChange).not.toHaveBeenCalled();
      expect(onRestrictedModelClick).not.toHaveBeenCalled();
      expect(onClose).not.toHaveBeenCalled();
      expect(screen.getByRole('note')).toHaveTextContent(reason);
      // Another provider of the same model can still be picked.
      expect(screen.getByTestId('row-trigger')).not.toHaveAttribute('aria-disabled');
      expect(screen.getByText('LobeHub').closest('button')).toHaveAttribute(
        'aria-disabled',
        'true',
      );
    });

    it("explains the provider whose details the popup shows, not the default one's", () => {
      render(
        <MultipleProvidersModelItem
          activeKey="anthropic-claude-opus-4-7"
          data={data}
          getDisabledReason={(_, providerId) => (providerId === 'lobehub' ? reason : undefined)}
          newLabel="new"
          onClose={vi.fn()}
          onModelChange={vi.fn()}
        />,
      );

      expect(screen.getByTestId('model-detail-panel')).toHaveTextContent(
        'anthropic/claude-opus-4-7',
      );
      expect(screen.queryByRole('note')).toBeNull();
    });

    it('dims the row only when every provider is disabled', () => {
      render(
        <MultipleProvidersModelItem
          activeKey=""
          data={data}
          getDisabledReason={() => reason}
          newLabel="new"
          onClose={vi.fn()}
          onModelChange={vi.fn()}
        />,
      );

      expect(screen.getByTestId('row-trigger')).toHaveAttribute('aria-disabled', 'true');
    });

    it('lets a restricted model keep its upsell over a disabled reason', () => {
      const onRestrictedModelClick = vi.fn();

      render(
        <MultipleProvidersModelItem
          activeKey=""
          data={data}
          getDisabledReason={() => reason}
          getRestrictedLabel={() => 'pro'}
          isModelRestricted={(_, providerId) => providerId === 'lobehub'}
          newLabel="new"
          onClose={vi.fn()}
          onModelChange={vi.fn()}
          onRestrictedModelClick={onRestrictedModelClick}
        />,
      );

      fireEvent.click(screen.getByText('Claude Opus 4.7'));

      expect(onRestrictedModelClick).toHaveBeenCalledWith('claude-opus-4-7', 'lobehub');
      expect(screen.queryByRole('note')).toBeNull();
    });
  });
});
