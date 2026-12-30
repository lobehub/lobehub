import {
  DropdownMenuPopup,
  DropdownMenuPortal,
  DropdownMenuPositioner,
  DropdownMenuRoot,
} from '@lobehub/ui';
import { fireEvent, render, renderHook, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useControls } from './useControls';

const mockFiles = vi.hoisted(() => ({
  current: [] as { enabled: boolean; id: string; name: string; type: string }[],
}));
const mockKnowledgeBases = vi.hoisted(() => ({
  current: [] as { enabled: boolean; id: string; name: string }[],
}));

vi.mock('@/store/agent', () => ({
  useAgentStore: (selector: (state: unknown) => unknown) =>
    selector({ toggleFile: vi.fn(), toggleKnowledgeBase: vi.fn() }),
}));

vi.mock('@/store/agent/selectors', () => ({
  agentByIdSelectors: {
    getAgentFilesById: () => () => mockFiles.current,
    getAgentKnowledgeBasesById: () => () => mockKnowledgeBases.current,
  },
}));

vi.mock('../../hooks/useAgentId', () => ({ useAgentId: () => 'agent-1' }));

// The footer is a real menu item, so it only renders inside an open menu popup —
// the same place the Attachments submenu mounts it.
const renderInMenu = (node: ReactNode) =>
  render(
    <DropdownMenuRoot open>
      <DropdownMenuPortal>
        <DropdownMenuPositioner>
          <DropdownMenuPopup>{node}</DropdownMenuPopup>
        </DropdownMenuPositioner>
      </DropdownMenuPortal>
    </DropdownMenuRoot>,
  );

describe('useControls', () => {
  beforeEach(() => {
    mockFiles.current = [];
    mockKnowledgeBases.current = [];
  });

  // Regression: the footer was only built once something was already attached, so a
  // fresh agent showed "No related files or libraries" with no way in — the first
  // library or file could never be attached from the composer.
  it('keeps the picker reachable when nothing is attached yet', () => {
    const openAttachKnowledgeModal = vi.fn();

    const { result } = renderHook(() => useControls({ openAttachKnowledgeModal }));

    expect(result.current.items).toHaveLength(0);
    expect(result.current.footer).not.toBeNull();

    renderInMenu(result.current.footer);
    fireEvent.click(screen.getByRole('menuitem', { name: 'knowledgeBase.related.browse' }));

    expect(openAttachKnowledgeModal).toHaveBeenCalledTimes(1);
  });

  it('switches the footer to "view more" once libraries or files are attached', () => {
    mockKnowledgeBases.current = [{ enabled: true, id: 'kb-1', name: 'Handbook' }];
    const openAttachKnowledgeModal = vi.fn();

    const { result } = renderHook(() => useControls({ openAttachKnowledgeModal }));

    expect(result.current.items).toHaveLength(1);
    expect(result.current.enabledCount).toBe(1);

    renderInMenu(result.current.footer);
    fireEvent.click(screen.getByRole('menuitem', { name: 'knowledgeBase.viewMore' }));

    expect(openAttachKnowledgeModal).toHaveBeenCalledTimes(1);
  });
});
