/**
 * @vitest-environment happy-dom
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import AgentSelfLearningCreatePage from './index';

const draftDomain = vi.hoisted(() => vi.fn());

vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('@/services/expertise', () => ({ expertiseService: { draftDomain } }));
vi.mock('@/features/SelfLearning/SurfaceGate', () => ({
  default: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock('@/features/NavHeader', () => ({ default: () => null }));
vi.mock('@/features/WideScreenContainer', () => ({
  default: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock('@/features/AgentBreadcrumb', () => ({ default: () => null }));

const storageKey = (agentId: string) => `self-learning:create:${agentId}`;

describe('AgentSelfLearningCreatePage', () => {
  beforeEach(() => localStorage.clear());
  afterEach(cleanup);

  it('keeps a direction still being generated for one agent out of the next one', async () => {
    let finish!: (draft: unknown) => void;
    draftDomain.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const router = createMemoryRouter(
      [{ element: <AgentSelfLearningCreatePage />, path: '/agent/:aid/self-evolving/new' }],
      { initialEntries: ['/agent/agt_a/self-evolving/new'] },
    );
    render(<RouterProvider router={router} />);

    const brief = screen.getAllByRole('textbox')[0];
    fireEvent.change(brief, { target: { value: 'Brief for A' } });
    fireEvent.keyDown(brief, { key: 'Enter', metaKey: true });
    expect(draftDomain).toHaveBeenCalledWith({ agentId: 'agt_a', brief: 'Brief for A' });

    await act(() => router.navigate('/agent/agt_b/self-evolving/new'));
    await act(async () =>
      finish({ canonEntries: [], domainFilter: 'f', layers: [], title: 'Direction for A' }),
    );

    expect(localStorage.getItem(storageKey('agt_b'))).toBeNull();
    expect(localStorage.getItem(storageKey('agt_a'))).toContain('Brief for A');
    expect(screen.queryByDisplayValue('Direction for A')).toBeNull();
  });
});
