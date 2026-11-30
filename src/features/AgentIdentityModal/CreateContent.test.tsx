import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import CreateAgentIdentityContent from './CreateContent';

const mocks = vi.hoisted(() => ({
  error: undefined as string | undefined,
}));

vi.mock('@lobehub/ui', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useModalContext: () => ({ close: vi.fn() }),
}));

vi.mock('@/components/EmojiPicker', () => ({ default: () => null }));
vi.mock('@/components/AgentAvatar', () => ({ default: () => null }));
vi.mock('@/components/AgentAvatar/pickerTab', () => ({ createAgentCharacterTab: () => ({}) }));
vi.mock('./BlindBoxAvatar', () => ({ default: () => null }));
vi.mock('./IdentityFields', () => ({ default: () => <div>identity fields</div> }));
vi.mock('./DeviceField', () => ({ default: () => <div>device field</div> }));
vi.mock('@/features/CreateVisibilityField', () => ({
  default: () => null,
  useCreateVisibility: () => ({ show: false }),
}));
vi.mock('@/store/global', () => ({
  useGlobalStore: (selector: (s: unknown) => unknown) => selector({}),
}));
vi.mock('@/store/global/selectors', () => ({
  globalGeneralSelectors: { currentLanguage: () => 'en-US' },
}));
vi.mock('./useCreateAgentIdentityForm', () => ({
  useCreateAgentIdentityForm: () => ({
    avatar: undefined,
    error: mocks.error,
    name: 'Alice',
    saving: false,
    setAvatar: vi.fn(),
    submit: vi.fn(),
    uploadAvatar: vi.fn(),
    uploading: false,
  }),
}));

beforeEach(() => {
  mocks.error = undefined;
});

afterEach(() => {
  cleanup();
});

describe('CreateAgentIdentityContent', () => {
  it('shows a failed create beside the submit button, as the slug field that carried it is not shown', () => {
    mocks.error = 'settingAgent.identity.createFailed';
    render(<CreateAgentIdentityContent onCreated={vi.fn()} />);

    expect(screen.getByRole('alert')).toHaveTextContent('settingAgent.identity.createFailed');
  });

  it('shows no alert while nothing has failed', () => {
    render(<CreateAgentIdentityContent onCreated={vi.fn()} />);

    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText('device field')).toBeInTheDocument();
  });
});
