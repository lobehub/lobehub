import * as lobeUi from '@lobehub/ui';
import i18next from 'i18next';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { openSingleSkillImportModal } from '@/features/SkillStore/SkillImportModal';

import { selectMarketSkillImport } from './skillImportMenu';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('selectMarketSkillImport', () => {
  it('routes GitHub to the catalog GitHub import page', () => {
    const onOpenGithub = vi.fn();
    const onOpenSingleModal = vi.fn();

    selectMarketSkillImport('github', { onOpenGithub, onOpenSingleModal });

    expect(onOpenGithub).toHaveBeenCalledTimes(1);
    expect(onOpenSingleModal).not.toHaveBeenCalled();
  });

  it.each(['url', 'file'] as const)(
    'opens a dedicated single-source modal for %s without duplicating GitHub',
    (source) => {
      const onOpenGithub = vi.fn();
      const onOpenSingleModal = vi.fn();

      selectMarketSkillImport(source, { onOpenGithub, onOpenSingleModal });

      expect(onOpenSingleModal).toHaveBeenCalledWith(source);
      expect(onOpenGithub).not.toHaveBeenCalled();
    },
  );
});

describe('openSingleSkillImportModal', () => {
  it('opens a focused modal per source with its own title and no source switcher', () => {
    const spy = vi.spyOn(lobeUi, 'createModal').mockImplementation(() => ({}) as never);
    vi.spyOn(i18next, 't').mockImplementation(((key: string) => key) as never);

    openSingleSkillImportModal('file');
    const fileCall = spy.mock.calls.at(-1)?.[0];
    expect(fileCall).toMatchObject({
      title: 'market.skills.import.archive',
      width: 'min(480px, calc(100vw - 24px))',
    });
    expect((fileCall?.content as { props?: unknown })?.props).toEqual({ source: 'file' });

    openSingleSkillImportModal('url');
    const urlCall = spy.mock.calls.at(-1)?.[0];
    expect(urlCall).toMatchObject({
      title: 'market.skills.import.url',
      width: 'min(480px, calc(100vw - 24px))',
    });
    expect((urlCall?.content as { props?: unknown })?.props).toEqual({ source: 'url' });
  });
});
