// @vitest-environment happy-dom
import { $getRoot, createEditor } from 'lexical';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  closeHomeDraft,
  followHomeRedirect,
  matchesHomeDraft,
  recoverHomeDraft,
  releaseHomeDraft,
} from '@/spa/homeDraft';

import { attachHomeDraft } from './homeDraft';

describe('Web Home composer handoff', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    document.body.innerHTML =
      '<div id="home-start"><textarea id="home-draft"></textarea></div><div id="root" inert><div contenteditable="true"></div></div>';
    document.getElementById('home-start')!.dataset.path = location.pathname;
  });

  afterEach(() => {
    history.replaceState(null, '', '/');
    document.body.replaceChildren();
    vi.useRealTimers();
  });

  const mountEditor = () => {
    const input = document.querySelector('textarea')!;
    input.focus();
    input.value = 'unfinished';
    const editor = createEditor();
    editor.setRootElement(document.querySelector('[contenteditable]'));
    const detach = attachHomeDraft(editor);
    const text = () => editor.getEditorState().read(() => $getRoot().getTextContent());
    return { detach, input, text };
  };

  it('waits for the verified destination and the final IME value, then transfers once', () => {
    const { input, text, detach } = mountEditor();
    vi.advanceTimersByTime(40);
    expect(text()).toBe('');
    input.dataset.composing = 'true';
    releaseHomeDraft();
    vi.advanceTimersByTime(40);
    expect(input.isConnected).toBe(true);
    expect(text()).toBe('');
    input.value = '你好\n**literal**';
    delete input.dataset.composing;
    input.dispatchEvent(new Event('compositionend'));
    vi.advanceTimersByTime(40);
    expect(text()).toBe('你好\n**literal**');
    expect(input.value).toBe('');
    expect(input.isConnected).toBe(false);
    expect(document.getElementById('root')!.inert).toBe(false);
    detach?.();
  });

  it('keeps unsent text available for recovery when a loader fails during handoff', () => {
    const { detach, input, text } = mountEditor();
    const recover = vi.fn();
    document.getElementById('home-start')!.addEventListener('loaderror', recover);
    releaseHomeDraft();
    recoverHomeDraft();
    releaseHomeDraft();
    vi.advanceTimersByTime(40);
    expect(recover).toHaveBeenCalledOnce();
    expect(input.isConnected).toBe(true);
    expect(input.value).toBe('unfinished');
    expect(text()).toBe('');
    closeHomeDraft();
    expect(input.value).toBe('');
    detach?.();
  });

  it('never imports an abandoned draft after an identity change or unmount', () => {
    const { detach, text } = mountEditor();
    releaseHomeDraft();
    closeHomeDraft();
    vi.advanceTimersByTime(40);
    expect(text()).toBe('');
    detach?.();
  });

  it('keeps typing through the verified default-home redirect only', () => {
    const { input, text, detach } = mountEditor();
    const shell = document.getElementById('home-start')!;
    followHomeRedirect('/team');
    expect(matchesHomeDraft(shell, '/')).toBe(true);
    expect(matchesHomeDraft(shell, '/other')).toBe(false);
    history.replaceState(null, '', '/team');
    expect(matchesHomeDraft(shell, '/team')).toBe(true);
    expect(matchesHomeDraft(shell, '/')).toBe(false);
    input.value = 'typed on the way';
    releaseHomeDraft();
    vi.advanceTimersByTime(40);
    expect(text()).toBe('typed on the way');
    detach?.();
  });

  it('drops a queued handoff if access changes before paint', () => {
    const { input, text, detach } = mountEditor();
    const revoke = releaseHomeDraft();
    revoke?.();
    vi.advanceTimersByTime(40);
    expect(input.isConnected).toBe(true);
    expect(text()).toBe('');
    detach?.();
  });
});
