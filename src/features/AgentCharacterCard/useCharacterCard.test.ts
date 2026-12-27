import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useAgentStore } from '@/store/agent';

import { useCharacterCard } from './useCharacterCard';

vi.mock('@/features/AgentSetting/store', () => ({
  useStore: (selector: (s: unknown) => unknown) => selector({ disabled: false, id: 'agent-a' }),
}));
vi.mock('@/features/AgentProfileArtwork', async () => ({
  resolveAgentBackground: (await import('@/features/AgentProfileArtwork/utils'))
    .resolveAgentBackground,
}));
vi.mock('@/features/ArtworkStudio', () => ({ styleReferencesForArtworkStyle: () => [] }));
vi.mock('@/hooks/useAppOrigin', () => ({ useAppOrigin: () => 'https://app.example.com' }));

const SHEET = 'https://example.com/sheet.webp';

describe('useCharacterCard', () => {
  const generateAgentArtwork = vi.fn();
  const generateAgentCharacterCard = vi.fn();
  const generateWith = async (agent: object) => {
    useAgentStore.setState({
      agentMap: { 'agent-a': agent },
      generateAgentArtwork,
      generateAgentCharacterCard,
    });
    const { result } = renderHook(() => useCharacterCard());
    await act(() => result.current.generate());
  };

  beforeEach(() => {
    generateAgentArtwork.mockReset().mockResolvedValue('https://example.com/cover.webp');
    generateAgentCharacterCard.mockReset().mockResolvedValue(SHEET);
  });

  it('draws the missing cover after the sheet, in the colours of the avatar', async () => {
    await generateWith({ avatar: 'https://example.com/avatar.png', name: 'Coco' });

    expect(generateAgentArtwork).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'agent-a',
        kind: 'background',
        referenceImageUrl: 'https://example.com/avatar.png',
      }),
    );
  });

  it('follows the new sheet when there is no avatar', async () => {
    await generateWith({ name: 'Coco' });

    expect(generateAgentArtwork).toHaveBeenCalledWith(
      expect.objectContaining({ referenceImageUrl: SHEET }),
    );
  });

  it('keeps a cover that is already there', async () => {
    await generateWith({ backgroundColor: 'https://example.com/cover.png' });

    expect(generateAgentArtwork).not.toHaveBeenCalled();
  });

  it('keeps a cover that was uploaded while the sheet was being drawn', async () => {
    generateAgentCharacterCard.mockImplementation(async () => {
      useAgentStore.setState({
        agentMap: { 'agent-a': { backgroundColor: 'https://example.com/uploaded.png' } },
      });
      return SHEET;
    });
    await generateWith({ name: 'Coco' });

    expect(generateAgentArtwork).not.toHaveBeenCalled();
  });

  it('draws no cover when the sheet was cancelled or failed', async () => {
    generateAgentCharacterCard.mockResolvedValueOnce(undefined);
    await generateWith({});
    generateAgentCharacterCard.mockRejectedValueOnce(new Error('No quota'));
    await generateWith({});

    expect(generateAgentArtwork).not.toHaveBeenCalled();
  });
});
