import { describe, expect, it } from 'vitest';

import { toReadableVersionNote } from './versionNote';

describe('toReadableVersionNote', () => {
  it('drops the change type written into the notes of older versions', () => {
    expect(toReadableVersionNote('generalize: 合并两条规则')).toBe('合并两条规则');
    expect(toReadableVersionNote('correct: fix the query')).toBe('fix the query');
  });

  it('drops it from every joined write of one operation', () => {
    expect(toReadableVersionNote('generalize: 去掉署名行 · example: 补一条案例')).toBe(
      '去掉署名行 · 补一条案例',
    );
  });

  it('leaves the same words alone inside a sentence', () => {
    const note = 'Shows one example: the weekly report';
    expect(toReadableVersionNote(note)).toBe(note);
  });

  it('keeps an absent note absent', () => {
    expect(toReadableVersionNote(null)).toBeNull();
  });
});
