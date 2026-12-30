import { toast } from '@lobehub/ui';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { useEffect } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useAgentStore } from '@/store/agent';
import { useAiInfraStore } from '@/store/aiInfra';

import { AgentProfileArtwork } from './index';

const mounts = vi.hoisted(() => ({ count: 0 }));

vi.mock('@/components/EmojiPicker', () => {
  const MockEmojiPicker = () => {
    useEffect(() => {
      mounts.count += 1;
    }, []);
    return <div data-testid="picker" />;
  };
  return { default: MockEmojiPicker };
});

const props = {
  agentId: 'agent',
  canEdit: true,
  locale: 'en-US',
  onAvatarChange: vi.fn(),
  onBackgroundChange: vi.fn(),
};

describe('AgentProfileArtwork', () => {
  beforeEach(() => {
    mounts.count = 0;
  });

  // A remount closes the popup, so picking a second shape or color would need reopening it.
  it('keeps the avatar picker mounted while a character is picked', () => {
    const { rerender } = render(<AgentProfileArtwork {...props} avatar="agent-avatar:cat:green" />);

    rerender(<AgentProfileArtwork {...props} avatar="agent-avatar:rocket:green" />);
    rerender(<AgentProfileArtwork {...props} avatar="agent-avatar:rocket:cyan" />);

    expect(mounts.count).toBe(1);
  });

  describe('with a cover', () => {
    const OLD = 'https://example.com/old.webp';
    const generateAgentArtwork = vi.fn();
    const cancelAgentArtworkGeneration = vi.fn().mockResolvedValue(undefined);
    const failWith = (background?: string) => {
      useAgentStore.setState({
        agentArtworkGenerationMap: { agent: { kind: 'background', status: 'error' } },
        cancelAgentArtworkGeneration,
        generateAgentArtwork,
      });
      useAiInfraStore.setState({
        enabledImageModelList: [
          { children: [{ abilities: {}, id: 'gpt-image-2' }], id: 'openai', name: 'OpenAI' },
        ],
      } as never);
      render(<AgentProfileArtwork {...props} background={background} characterStyle="pixel" />);
    };

    beforeEach(() => {
      vi.clearAllMocks();
    });

    it('goes back to it when the new one could not be drawn', () => {
      failWith(OLD);
      fireEvent.click(screen.getByText('settingAgent.artwork.background.keep'));

      expect(cancelAgentArtworkGeneration).toHaveBeenCalledWith('agent');
      expect(props.onBackgroundChange).not.toHaveBeenCalled();
    });

    it('offers it back once it was replaced', async () => {
      const success = vi.spyOn(toast, 'success').mockReturnValue(undefined as never);
      generateAgentArtwork.mockResolvedValue('https://example.com/new.webp');
      failWith(OLD);
      await act(async () => {
        fireEvent.click(screen.getByText('settingAgent.artwork.retry'));
      });

      expect(generateAgentArtwork).toHaveBeenCalledWith(
        expect.objectContaining({ kind: 'background', style: 'pixel' }),
      );
      const [options] = success.mock.calls[0] as unknown as [
        { actions: { onClick: () => void }[] },
      ];
      options.actions[0].onClick();
      expect(props.onBackgroundChange).toHaveBeenCalledWith(OLD);
    });

    it('says nothing when the drawing was cancelled', async () => {
      const success = vi.spyOn(toast, 'success').mockReturnValue(undefined as never);
      generateAgentArtwork.mockResolvedValue(undefined);
      failWith(OLD);
      await act(async () => {
        fireEvent.click(screen.getByText('settingAgent.artwork.retry'));
      });

      expect(success).not.toHaveBeenCalled();
    });
  });
});
