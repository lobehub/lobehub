/**
 * @vitest-environment happy-dom
 */
import { act, fireEvent, render, screen } from '@testing-library/react';
import { createElement } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { PaperText } from './PaperText';

const setup = (onSave: (value: string) => Promise<void>) => {
  const element = (value: string) =>
    createElement(PaperText, { label: 'Note', maxLength: 80, onSave, placeholder: '…', value });
  const view = render(element('old'));

  return {
    field: screen.getByLabelText<HTMLTextAreaElement>('Note'),
    setValue: (value: string) => view.rerender(element(value)),
  };
};

const deferred = () => {
  let reject!: (error: Error) => void;
  let resolve!: () => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });

  return { promise, reject, resolve };
};

describe('PaperText', () => {
  it('keeps the text when the save fails after the value was shown at once', async () => {
    const request = deferred();
    const onSave = vi.fn(() => request.promise);
    const { field, setValue } = setup(onSave);

    fireEvent.change(field, { target: { value: 'new' } });
    fireEvent.blur(field);
    setValue('new');
    // Passing through the field meanwhile must not count as saved.
    fireEvent.blur(field);
    await act(async () => {
      request.reject(new Error('offline'));
    });
    setValue('old');

    expect(field.value).toBe('new');
    fireEvent.blur(field);
    expect(onSave).toHaveBeenCalledTimes(2);
  });

  it('follows the saved value again once the save went through', async () => {
    const request = deferred();
    const { field, setValue } = setup(() => request.promise);

    fireEvent.change(field, { target: { value: 'new' } });
    fireEvent.blur(field);
    setValue('new');
    await act(async () => {
      request.resolve();
    });
    setValue('newer');

    expect(field.value).toBe('newer');
  });
});
