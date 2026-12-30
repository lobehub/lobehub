import type { WorkSummaryItem } from '@lobechat/types';
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import WorkSummaryCard from './WorkSummaryCard';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('@/business/client/features/WorkCardActions', () => ({
  default: () => <button data-testid="work-card-actions" type="button" />,
}));

vi.mock('@/features/Artboard/openArtboard', () => ({
  openArtboard: vi.fn(),
}));

vi.mock('@/store/chat', () => ({
  useChatStore: (selector: (s: unknown) => unknown) =>
    selector({
      openCanvas: vi.fn(),
      openDocument: vi.fn(),
      openFilePreview: vi.fn(),
      openTaskDetail: vi.fn(),
    }),
}));

vi.mock('@/store/mcpApp/store', () => ({
  mcpAppSelectors: { linkApp: () => () => undefined },
  useMcpAppStore: (selector: (s: unknown) => unknown) => selector({}),
}));

vi.mock('./FileWorkActions', () => ({
  default: () => <div data-testid="file-work-actions" />,
}));

vi.mock('./useResourceDeletedPrompt', () => ({
  useResourceDeletedPrompt: () => vi.fn(),
}));

const createWorkItem = (overrides: Partial<WorkSummaryItem> = {}): WorkSummaryItem =>
  ({
    description: '/workspace/sample.xlsx',
    event: {
      cumulativeUsage: null,
      id: 'evt_1',
      metadata: {
        fileId: 'file_1',
        filePath: '/workspace/sample.xlsx',
        fileUrl: 'https://cdn.example.com/sample.xlsx',
      },
      version: 1,
    },
    id: 'work_file_1',
    identifier: 'sample.xlsx',
    resourceDeleted: false,
    resourceId: 'user:topic:/workspace/sample.xlsx',
    title: 'sample.xlsx',
    totalCost: 0.04,
    type: 'file',
    url: 'https://cdn.example.com/sample.xlsx',
    ...overrides,
  }) as WorkSummaryItem;

describe('WorkSummaryCard cost alignment', () => {
  it('places cost and business actions beside FileWorkActions in order on file cards with actions enabled', () => {
    render(<WorkSummaryCard showActions item={createWorkItem()} />);

    const costBadge = screen.getByTitle('workingPanel.works.totalCost');
    const businessActions = screen.getByTestId('work-card-actions');
    const fileActions = screen.getByTestId('file-work-actions');
    const title = screen.getByText('sample.xlsx');

    expect(costBadge.textContent).toBe('0.04');
    expect(costBadge.parentElement).toBe(fileActions.parentElement);
    expect(businessActions.parentElement).toBe(fileActions.parentElement);
    expect(costBadge.parentElement).not.toBe(title.parentElement);
    expect(Array.from(fileActions.parentElement!.children)).toEqual([
      costBadge,
      businessActions,
      fileActions,
    ]);
  });

  it('keeps cost in the title row when showActions is false', () => {
    render(<WorkSummaryCard item={createWorkItem()} showActions={false} />);

    const costBadge = screen.getByTitle('workingPanel.works.totalCost');
    const title = screen.getByText('sample.xlsx');

    expect(screen.queryByTestId('file-work-actions')).toBeNull();
    expect(screen.queryByTestId('work-card-actions')).toBeNull();
    expect(costBadge.parentElement).toBe(title.parentElement);
  });

  it('keeps cost and business actions in the title row when the file resource is deleted', () => {
    render(<WorkSummaryCard showActions item={createWorkItem({ resourceDeleted: true })} />);

    const costBadge = screen.getByTitle('workingPanel.works.totalCost');
    const businessActions = screen.getByTestId('work-card-actions');
    const title = screen.getByText('sample.xlsx');

    expect(screen.queryByTestId('file-work-actions')).toBeNull();
    expect(costBadge.parentElement).toBe(title.parentElement);
    expect(businessActions.parentElement).toBe(title.parentElement);
    expect(Array.from(title.parentElement!.children).slice(-2)).toEqual([
      costBadge,
      businessActions,
    ]);
  });

  it('keeps cost and business actions in the title row for non-file Work cards', () => {
    render(
      <WorkSummaryCard
        showActions
        item={createWorkItem({
          description: 'Project notes',
          event: {
            cumulativeUsage: null,
            id: 'evt_2',
            metadata: null,
            version: 1,
          } as WorkSummaryItem['event'],
          id: 'work_doc_1',
          identifier: 'DOC-1',
          resourceId: 'doc_1',
          title: 'Spec Document',
          type: 'document',
          url: null,
        })}
      />,
    );

    const costBadge = screen.getByTitle('workingPanel.works.totalCost');
    const businessActions = screen.getByTestId('work-card-actions');
    const title = screen.getByText('Spec Document');

    expect(screen.queryByTestId('file-work-actions')).toBeNull();
    expect(costBadge.parentElement).toBe(title.parentElement);
    expect(businessActions.parentElement).toBe(title.parentElement);
    expect(Array.from(title.parentElement!.children).slice(-2)).toEqual([
      costBadge,
      businessActions,
    ]);
  });
});
