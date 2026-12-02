import { confirmModal as baseConfirmModal } from '@lobehub/ui';
import { describe, expect, it, vi } from 'vitest';

import { confirmModal } from './index';

vi.mock('@lobehub/ui', () => ({ confirmModal: vi.fn() }));
vi.mock('i18next', () => ({ t: (key: string) => `t:${key}` }));

describe('confirmModal', () => {
  it('defaults cancelText to the localized common:cancel', () => {
    confirmModal({ title: 'x' });
    expect(baseConfirmModal).toHaveBeenCalledWith({ cancelText: 't:cancel', title: 'x' });
  });

  it('keeps an explicit cancelText', () => {
    confirmModal({ cancelText: 'Nope', title: 'x' });
    expect(baseConfirmModal).toHaveBeenLastCalledWith({ cancelText: 'Nope', title: 'x' });
  });
});
