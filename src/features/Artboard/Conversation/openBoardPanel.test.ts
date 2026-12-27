import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useChatStore } from '@/store/chat';
import { useGlobalStore } from '@/store/global';

import { openBoardPanel } from './openBoardPanel';

const feature = vi.hoisted(() => ({ enabled: true }));
vi.mock('../useArtboardFeature', () => ({ isArtboardEnabled: () => feature.enabled }));

describe('openBoardPanel', () => {
  const openArtboardView = vi.fn();
  const openWorkingSidebar = vi.fn();

  beforeEach(() => {
    openArtboardView.mockReset();
    openWorkingSidebar.mockReset();
    useChatStore.setState({ openArtboardView } as never);
    feature.enabled = true;
    useGlobalStore.setState({ openWorkingSidebar } as never);
  });

  afterEach(() => window.history.replaceState(null, '', '/'));

  it('opens the artboard as a tab of the working sidebar', () => {
    openBoardPanel('art_1');
    expect(openWorkingSidebar).toHaveBeenCalledWith('artboard:art_1');
  });

  it('opens the artboard in the portal of a group chat, which has no working sidebar', () => {
    window.history.replaceState(null, '', '/acme/group/cg_1/tpc_1');
    openBoardPanel('art_1');
    expect(openArtboardView).toHaveBeenCalledWith('art_1');
    expect(openWorkingSidebar).not.toHaveBeenCalled();
  });

  it('does nothing while the feature is off', () => {
    feature.enabled = false;
    openBoardPanel('art_1');
    expect(openWorkingSidebar).not.toHaveBeenCalled();
  });
});
