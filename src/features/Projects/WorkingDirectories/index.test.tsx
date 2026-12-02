import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ProjectEnvironment } from './index';

const mockState = vi.hoisted(() => ({
  environment: {
    configuration: {
      kind: 'code' as const,
      managedDeviceEnvironmentId: 'env-initial',
      notes: 'initial notes',
    },
    description: 'Project env',
    id: 'proj-env-1',
    name: 'Project One',
  },
  updateProjectEnvironment: vi.fn().mockResolvedValue(undefined),
  useFetchEnvironments: vi.fn().mockReturnValue({
    error: undefined,
    hasData: true,
    revalidate: vi.fn(),
  }),
}));

vi.mock('@/store/projectWorkingDirectory', () => ({
  useProjectDirectoryStore: (selector: (s: any) => any) =>
    selector({
      updateProjectEnvironment: mockState.updateProjectEnvironment,
      useFetchEnvironments: mockState.useFetchEnvironments,
    }),
  useProjectEnvironments: () => [mockState.environment],
}));

vi.mock('@/features/EnvironmentManager/EnvironmentForm', () => ({
  default: () => <div data-testid="env-form" />,
}));

vi.mock('@/features/EnvironmentManager/EnvironmentSummary', () => ({
  default: () => <div data-testid="env-summary" />,
}));

vi.mock('@/features/EnvironmentManager/InlineField', () => ({
  default: ({
    label,
    onSave,
    value,
  }: {
    label: string;
    onSave: (v: string) => void;
    value: string;
  }) => <input aria-label={label} defaultValue={value} onBlur={(e) => onSave(e.target.value)} />,
}));

vi.mock('@/features/EnvironmentManager/PanelSection', () => ({
  default: ({ children, title }: { children: React.ReactNode; title: string }) => (
    <section aria-label={title}>{children}</section>
  ),
}));

describe('ProjectEnvironment — Managed Cloud Device binding via project_environments', () => {
  beforeEach(() => {
    mockState.updateProjectEnvironment.mockClear();
  });

  it('persists managedDeviceEnvironmentId through updateProjectEnvironment without dropping other config', () => {
    render(<ProjectEnvironment canManage projectId="proj-1" />);

    const input = screen.getByRole('textbox', { name: 'Managed Cloud Device Environment' });
    expect((input as HTMLInputElement).value).toBe('env-initial');

    fireEvent.blur(input, { target: { value: ' env-new-42 ' } });

    expect(mockState.updateProjectEnvironment).toHaveBeenCalledWith({
      configuration: {
        kind: 'code',
        managedDeviceEnvironmentId: 'env-new-42',
        notes: 'initial notes',
      },
      projectId: 'proj-1',
    });
  });

  it('renders read-only managedDeviceEnvironmentId for non-managers', () => {
    render(<ProjectEnvironment canManage={false} projectId="proj-1" />);

    expect(screen.getByText('env-initial')).toBeTruthy();
  });
});
