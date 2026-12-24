/**
 * @vitest-environment happy-dom
 */
import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { type QualityMenuOptions, useQualityMenu } from './useQualityMenu';

interface Choice {
  checked: boolean;
  key: string;
  onCheckedChange: () => void;
}

const setup = (options: Partial<QualityMenuOptions> = {}) => {
  const onChange = vi.fn();
  const { result } = renderHook(() =>
    useQualityMenu({
      deviceName: 'Studio',
      disabled: false,
      onChange,
      quality: {},
      resizable: true,
      supported: true,
      ...options,
    }),
  );
  const choices = result.current.items.flatMap(
    (item) => (item as { children?: Choice[] }).children ?? [],
  );
  return { choices, menu: result.current, onChange };
};

describe('useQualityMenu', () => {
  it('says to update a streamed Mac that cannot follow the limits', () => {
    const { menu } = setup({ quality: { maxBitrate: 5_000_000 }, supported: false });
    expect(menu).toMatchObject({
      active: false,
      disabled: true,
      title: 'streaming.quality.outdated',
    });
  });

  it('waits without blaming the version until the Mac has answered', () => {
    const { menu } = setup({ supported: undefined });
    expect(menu).toMatchObject({ disabled: true, title: 'streaming.quality.title' });
  });

  it('checks what is in force and changes one limit at a time, back to automatic too', () => {
    const { choices, menu, onChange } = setup({ quality: { maxShortSide: 1080 } });
    expect(menu.active).toBe(true);
    expect(choices.filter(({ checked }) => checked).map(({ key }) => key)).toEqual([
      'maxShortSide-1080',
      'maxBitrate-auto',
    ]);

    for (const key of ['maxBitrate-5000000', 'maxShortSide-auto'])
      choices.find((choice) => choice.key === key)!.onCheckedChange();
    expect(onChange.mock.calls).toEqual([
      [{ maxBitrate: 5_000_000 }],
      [{ maxShortSide: undefined }],
    ]);
  });

  it('offers the pixel density only when the streamed Mac follows it', () => {
    const scaleKeys = (options: Partial<QualityMenuOptions>) =>
      setup(options)
        .choices.filter(({ key }) => key.startsWith('scale'))
        .map(({ key }) => key);
    expect(scaleKeys({ scaleSupported: true })).toEqual(['scale-auto', 'scale-2', 'scale-1']);
    expect(scaleKeys({ scaleSupported: false })).toEqual([]);
    expect(scaleKeys({ resizable: false, scaleSupported: true })).toEqual([]);

    const { choices, menu, onChange } = setup({ quality: { scale: 1 }, scaleSupported: true });
    expect(menu.active).toBe(true);
    choices.find(({ key }) => key === 'scale-2')!.onCheckedChange();
    expect(onChange).toHaveBeenCalledWith({ scale: 2 });
  });

  it('leaves resolution out for a source of fixed size, also from the highlight', () => {
    const { choices, menu } = setup({ quality: { maxShortSide: 1080 }, resizable: false });
    expect(choices.some(({ key }) => key.startsWith('maxShortSide'))).toBe(false);
    expect(menu.active).toBe(false);
  });
});
